import { sql, type Tx } from '@poietic-tech/issues-db';
import { type Attachment, formatIssueKey, isIdOf } from '@poietic-tech/issues-schema';
import { findFor, type Target, writeTo } from '../access/targets.ts';
import { whereAllowed } from '../access/where-allowed.ts';
import { nowIso, type ServiceContext } from '../context.ts';
import { conflict, DomainError, notFound } from '../errors.ts';
import { recordEvent } from '../events.ts';
import { toUserOwner, toUserSummary } from '../mappers.ts';
import { anIssue, findIssueFor } from '../refs.ts';
import { type BlobStore, newBlobKey, sha256Hex } from '../storage/blob-store.ts';
import { sanitizeFilename, sniffContentType } from '../storage/content-type.ts';

export const DEFAULT_MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

async function loadAttachment(
  db: Tx,
  id: string,
): Promise<(Attachment & { storageKey: string }) | undefined> {
  if (!isIdOf('attachment', id)) return undefined;
  const r = await db
    .selectFrom('attachments as a')
    .innerJoin('users as u', 'u.id', 'a.uploader_id')
    .leftJoin('users as o', 'o.id', 'u.owner_id')
    .selectAll('a')
    .select([
      'u.handle',
      'u.name',
      'u.kind',
      'u.avatar_url',
      'u.owner_id',
      'o.handle as owner_handle',
    ])
    .where('a.id', '=', id)
    .executeTakeFirst();
  return r ? toAttachment(r) : undefined;
}

function toAttachment(r: {
  id: string;
  issue_id: string;
  comment_id: string | null;
  uploader_id: string;
  filename: string;
  content_type: string;
  size: number;
  sha256: string;
  storage_key: string;
  created_at: string;
  deleted_at: string | null;
  handle: string;
  name: string;
  kind: 'human' | 'agent' | 'system';
  avatar_url: string | null;
  owner_id: string | null;
  owner_handle: string | null;
}): Attachment & { storageKey: string } {
  return {
    id: r.id,
    issueId: r.issue_id,
    commentId: r.comment_id,
    uploader: toUserSummary(
      {
        id: r.uploader_id,
        handle: r.handle,
        name: r.name,
        kind: r.kind,
        avatarUrl: r.avatar_url,
      },
      toUserOwner(r.owner_id, r.owner_handle),
    ),
    filename: r.filename,
    contentType: r.content_type,
    size: r.size,
    sha256: r.sha256,
    url: `/api/v1/attachments/${r.id}/content`,
    createdAt: r.created_at,
    deletedAt: r.deleted_at,
    storageKey: r.storage_key,
  };
}

function publicView({ storageKey: _key, ...a }: Attachment & { storageKey: string }): Attachment {
  return a;
}

async function issueRef(db: Tx, issueId: string) {
  const r = await db
    .selectFrom('issues as i')
    .innerJoin('projects as p', 'p.id', 'i.project_id')
    .select(['i.id', 'i.number', 'i.title', 'i.project_id', 'i.deleted_at', 'p.key'])
    .where('i.id', '=', issueId)
    .executeTakeFirstOrThrow();
  return {
    ref: { id: r.id, key: formatIssueKey(r.key, r.number), title: r.title },
    projectId: r.project_id,
    issueDeleted: r.deleted_at !== null,
  };
}

export interface UploadInput {
  filename: string;
  data: Uint8Array;
  commentId?: string | undefined;
}

/**
 * Stores a file and attaches it to an issue (optionally to one of its comments). The bytes are written to the
 * blob store *before* the (short) write transaction, and removed again if the transaction fails. That can take a while,
 * so the caller is asked about twice: before anything is stored, and again for the write.
 * The content type is detected from the bytes, never taken from the client.
 */
export async function uploadAttachment(
  ctx: ServiceContext,
  blobs: BlobStore,
  issueRefOrId: string,
  input: UploadInput,
  opts: { maxBytes?: number } = {},
): Promise<Attachment> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  if (input.data.byteLength === 0) throw new DomainError('VALIDATION_FAILED', 'The file is empty');
  if (input.data.byteLength > maxBytes)
    throw new DomainError(
      'PAYLOAD_TOO_LARGE',
      `Files are limited to ${Math.round(maxBytes / 1024 / 1024)} MB`,
    );
  const requireLive = (row: { deleted_at: string | null }) => {
    if (row.deleted_at) throw conflict('Cannot attach files to a deleted issue');
  };
  requireLive(await findIssueFor(ctx, ctx.db.kysely, issueRefOrId, 'issue.edit'));
  const filename = sanitizeFilename(input.filename);
  const contentType = sniffContentType(input.data, filename);
  const key = newBlobKey();
  await blobs.put(key, input.data, contentType);
  try {
    return await writeTo(ctx, 'issue.edit', anIssue(issueRefOrId), async (tx, issue) => {
      requireLive(issue);
      if (input.commentId) {
        const comment = await tx
          .selectFrom('comments')
          .select(['id', 'issue_id'])
          .where('id', '=', input.commentId)
          .executeTakeFirst();
        if (!comment || comment.issue_id !== issue.id) throw notFound('Comment', input.commentId);
      }
      const id = ctx.ids('attachment');
      await tx
        .insertInto('attachments')
        .values({
          id,
          issue_id: issue.id,
          comment_id: input.commentId ?? null,
          uploader_id: ctx.actor.id,
          filename,
          content_type: contentType,
          size: input.data.byteLength,
          sha256: sha256Hex(input.data),
          storage_key: key,
          created_at: nowIso(ctx),
          deleted_at: null,
        })
        .execute();
      const attachment = publicView((await loadAttachment(tx, id))!);
      const { ref, projectId } = await issueRef(tx, issue.id);
      await recordEvent(tx, ctx, 'attachment.created', {
        projectId,
        issueId: issue.id,
        data: { attachment, issue: ref },
      });
      return attachment;
    });
  } catch (error) {
    await blobs.delete(key).catch(() => {});
    throw error;
  }
}

/**
 * Attachments of an issue, oldest first. Attachments of a deleted comment (like those of a trashed issue) are
 * deleted content: `attachment.view` takes `write` on the project for them.
 */
export async function listAttachments(
  ctx: ServiceContext,
  issueRefOrId: string,
): Promise<Attachment[]> {
  const issue = await findIssueFor(ctx, ctx.db.kysely, issueRefOrId, 'issue.view');
  const rows = await ctx.db.kysely
    .selectFrom('attachments as a')
    .innerJoin('issues as i', 'i.id', 'a.issue_id')
    .innerJoin('users as u', 'u.id', 'a.uploader_id')
    .leftJoin('users as o', 'o.id', 'u.owner_id')
    .leftJoin('comments as c', 'c.id', 'a.comment_id')
    .selectAll('a')
    .select([
      'u.handle',
      'u.name',
      'u.kind',
      'u.avatar_url',
      'u.owner_id',
      'o.handle as owner_handle',
    ])
    .where('a.issue_id', '=', issue.id)
    .where('a.deleted_at', 'is', null)
    .where(
      whereAllowed(await ctx.permissions.filter('attachment.view'), {
        project: 'i.project_id',
        people: { uploader: 'a.uploader_id' },
        flags: {
          // Without a comment, the left join yields null, as for a comment that isn't deleted.
          on_removed_comment: sql<boolean>`c.deleted_at is not null`,
          'issue.deleted': sql<boolean>`i.deleted_at is not null`,
        },
      }),
    )
    .orderBy('a.created_at')
    .execute();
  return rows.map((r) => publicView(toAttachment(r)));
}

/** An attachment whose file is still there. A deleted one isn't found by anybody. */
const anAttachment = (
  id: string,
): Target<{
  attachment: Attachment & { storageKey: string };
  issue: Awaited<ReturnType<typeof issueRef>>;
  onRemovedComment: boolean;
}> => ({
  kind: 'Attachment',
  ref: id,
  async find(db) {
    const attachment = await loadAttachment(db, id);
    if (!attachment || attachment.deletedAt) return undefined;
    return {
      attachment,
      issue: await issueRef(db, attachment.issueId),
      onRemovedComment: await commentDeleted(db, attachment.commentId),
    };
  },
  question: ({ attachment, issue, onRemovedComment }) => ({
    in: issue.projectId,
    uploader: attachment.uploader.id,
    on_removed_comment: onRemovedComment,
    'issue.deleted': issue.issueDeleted,
  }),
});

export async function getAttachment(
  ctx: ServiceContext,
  id: string,
): Promise<Attachment & { storageKey: string }> {
  return (await findFor(ctx, ctx.db.kysely, 'attachment.view', anAttachment(id))).attachment;
}

async function commentDeleted(db: Tx, commentId: string | null): Promise<boolean> {
  if (!commentId) return false;
  const row = await db
    .selectFrom('comments')
    .select('deleted_at')
    .where('id', '=', commentId)
    .executeTakeFirst();
  return row?.deleted_at != null;
}

/** Deletes an attachment (its uploader, or a manager). The row is kept for history; the bytes are removed. */
export async function deleteAttachment(
  ctx: ServiceContext,
  blobs: BlobStore,
  id: string,
): Promise<Attachment> {
  const deleted = await writeTo(ctx, 'attachment.delete', anAttachment(id), async (tx, found) => {
    const { attachment, issue } = found;
    const now = nowIso(ctx);
    await tx.updateTable('attachments').set({ deleted_at: now }).where('id', '=', id).execute();
    const view = { ...publicView(attachment), deletedAt: now };
    await recordEvent(tx, ctx, 'attachment.deleted', {
      projectId: issue.projectId,
      issueId: attachment.issueId,
      data: { attachment: view, issue: issue.ref },
    });
    return { view, key: attachment.storageKey };
  });
  await blobs.delete(deleted.key).catch(() => {}); // best effort; orphaned bytes are harmless
  return deleted.view;
}
