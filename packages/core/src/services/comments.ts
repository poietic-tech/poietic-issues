import { sql, type Tx } from '@poietic-tech/issues-db';
import {
  type Comment,
  type CreateCommentInput,
  CreateCommentInputSchema,
  formatIssueKey,
  isIdOf,
  type UpdateCommentInput,
  UpdateCommentInputSchema,
} from '@poietic-tech/issues-schema';
import { guardedWrite } from '../access/guarded-write.ts';
import { requireAction } from '../access/permissions.ts';
import { factsOf, requireOn, rowOf, type Target, writeTo } from '../access/targets.ts';
import { whereAllowed } from '../access/where-allowed.ts';
import { nowIso, type ServiceContext } from '../context.ts';
import { conflict, parseInput } from '../errors.ts';
import { recordEvent } from '../events.ts';
import { toComment, toUserOwner, toUserSummary } from '../mappers.ts';
import { anIssue, findIssueFor } from '../refs.ts';

async function loadComment(db: Tx, id: string): Promise<Comment | undefined> {
  const row = await db
    .selectFrom('comments as c')
    .innerJoin('users as u', 'u.id', 'c.author_id')
    .leftJoin('users as o', 'o.id', 'u.owner_id')
    .selectAll('c')
    .select([
      'u.handle',
      'u.name',
      'u.kind',
      'u.avatar_url',
      'u.owner_id',
      'o.handle as owner_handle',
    ])
    .where('c.id', '=', id)
    .executeTakeFirst();
  return row
    ? toComment(
        row,
        toUserSummary(
          {
            id: row.author_id,
            handle: row.handle,
            name: row.name,
            kind: row.kind,
            avatarUrl: row.avatar_url,
          },
          toUserOwner(row.owner_id, row.owner_handle),
        ),
      )
    : undefined;
}

async function issueRefFor(db: Tx, issueId: string) {
  const row = await db
    .selectFrom('issues as i')
    .innerJoin('projects as p', 'p.id', 'i.project_id')
    .select(['i.id', 'i.number', 'i.title', 'i.project_id', 'i.deleted_at', 'p.key'])
    .where('i.id', '=', issueId)
    .executeTakeFirstOrThrow();
  return {
    ref: { id: row.id, key: formatIssueKey(row.key, row.number), title: row.title },
    projectId: row.project_id,
    issueDeleted: row.deleted_at !== null,
  };
}

/**
 * Comments on an issue, oldest first. Deleted comments are excluded unless requested, and only those who may see them
 * (`comment.view`, which takes `write` on the project) get them: for anyone else `includeDeleted` is ignored.
 */
export async function listComments(
  ctx: ServiceContext,
  issueRef: string,
  opts: { includeDeleted?: boolean } = {},
): Promise<Comment[]> {
  const issue = await findIssueFor(ctx, ctx.db.kysely, issueRef, 'issue.view');
  let q = ctx.db.kysely
    .selectFrom('comments as c')
    .innerJoin('issues as i', 'i.id', 'c.issue_id')
    .innerJoin('users as u', 'u.id', 'c.author_id')
    .leftJoin('users as o', 'o.id', 'u.owner_id')
    .selectAll('c')
    .select([
      'u.handle',
      'u.name',
      'u.kind',
      'u.avatar_url',
      'u.owner_id',
      'o.handle as owner_handle',
    ])
    .where('c.issue_id', '=', issue.id)
    .where(
      whereAllowed(await ctx.permissions.filter('comment.view'), {
        project: 'i.project_id',
        people: { author: 'c.author_id' },
        flags: {
          removed: sql<boolean>`c.deleted_at is not null`,
          'issue.deleted': sql<boolean>`i.deleted_at is not null`,
        },
      }),
    )
    .orderBy('c.created_at')
    .orderBy('c.id');
  if (!opts.includeDeleted) q = q.where('c.deleted_at', 'is', null);
  const rows = await q.execute();
  return rows.map((row) =>
    toComment(
      row,
      toUserSummary(
        {
          id: row.author_id,
          handle: row.handle,
          name: row.name,
          kind: row.kind,
          avatarUrl: row.avatar_url,
        },
        toUserOwner(row.owner_id, row.owner_handle),
      ),
    ),
  );
}

export async function createComment(
  ctx: ServiceContext,
  issueRef: string,
  input: CreateCommentInput,
): Promise<Comment> {
  const data = parseInput(CreateCommentInputSchema, input);
  const target = anIssue(issueRef);
  return guardedWrite(ctx, {
    facts: (db) => factsOf(db, target),
    async decide(issue) {
      // Commenting is a right on the project, which doesn't say that the caller can see this issue.
      await requireOn(ctx, 'issue.view', issue, target);
      await requireAction(ctx, 'project.comment', { in: issue!.in }, target);
    },
    async write(tx) {
      const issue = await rowOf(tx, target);
      if (issue.deleted_at) throw conflict('Cannot comment on a deleted issue');
      const now = nowIso(ctx);
      const id = ctx.ids('comment');
      await tx
        .insertInto('comments')
        .values({
          id,
          issue_id: issue.id,
          author_id: ctx.actor.id,
          parent_comment_id: null,
          body: data.body,
          created_at: now,
          updated_at: now,
          edited_at: null,
          deleted_at: null,
        })
        .execute();
      const comment = (await loadComment(tx, id))!;
      const { ref } = await issueRefFor(tx, issue.id);
      await recordEvent(tx, ctx, 'comment.created', {
        projectId: issue.project_id,
        issueId: issue.id,
        data: { comment, issue: ref },
      });
      return comment;
    },
  });
}

/** A comment that can still be changed. A removed one isn't there for anybody, whatever they may do. */
const aComment = (id: string): Target<{ comment: Comment; in: string; issueDeleted: boolean }> => ({
  kind: 'Comment',
  ref: id,
  async find(db) {
    const comment = isIdOf('comment', id) ? await loadComment(db, id) : undefined;
    if (!comment || comment.deletedAt) return undefined;
    const { projectId, issueDeleted } = await issueRefFor(db, comment.issueId);
    return { comment, in: projectId, issueDeleted };
  },
  question: (row) => ({
    in: row.in,
    author: row.comment.authorId,
    removed: false,
    'issue.deleted': row.issueDeleted,
  }),
});

export async function updateComment(
  ctx: ServiceContext,
  id: string,
  input: UpdateCommentInput,
): Promise<Comment> {
  const data = parseInput(UpdateCommentInputSchema, input);
  return writeTo(ctx, 'comment.edit', aComment(id), async (tx, { comment: existing }) => {
    if (existing.body === data.body) return existing;
    const now = nowIso(ctx);
    await tx
      .updateTable('comments')
      .set({ body: data.body, updated_at: now, edited_at: now })
      .where('id', '=', id)
      .execute();
    const comment = (await loadComment(tx, id))!;
    const { ref, projectId } = await issueRefFor(tx, comment.issueId);
    await recordEvent(tx, ctx, 'comment.updated', {
      projectId,
      issueId: comment.issueId,
      data: { comment, issue: ref },
    });
    return comment;
  });
}

export async function deleteComment(ctx: ServiceContext, id: string): Promise<Comment> {
  return writeTo(ctx, 'comment.edit', aComment(id), async (tx) => {
    const now = nowIso(ctx);
    await tx
      .updateTable('comments')
      .set({ deleted_at: now, updated_at: now })
      .where('id', '=', id)
      .execute();
    const comment = (await loadComment(tx, id))!;
    const { ref, projectId } = await issueRefFor(tx, comment.issueId);
    await recordEvent(tx, ctx, 'comment.deleted', {
      projectId,
      issueId: comment.issueId,
      data: { comment, issue: ref },
    });
    return comment;
  });
}
