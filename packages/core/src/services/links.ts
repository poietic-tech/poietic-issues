import { type Database, type Kysely, type RawBuilder, sql, type Tx } from '@poietic-tech/issues-db';
import {
  type CreateLinkInput,
  CreateLinkInputSchema,
  formatIssueKey,
  isIdOf,
  type IssueLink,
  type LinkType,
} from '@poietic-tech/issues-schema';
import { guardedWrite } from '../access/guarded-write.ts';
import { requireAction } from '../access/permissions.ts';
import { factsOf, type Named, requireOn, rowOf } from '../access/targets.ts';
import { whereAllowed } from '../access/where-allowed.ts';
import { nowIso, type ServiceContext } from '../context.ts';
import { conflict, invalidRelation, isUniqueViolation, notFound, parseInput } from '../errors.ts';
import { recordEvent } from '../events.ts';
import { toLinkType } from '../mappers.ts';
import { anIssue, findIssueFor } from '../refs.ts';

export async function listLinkTypes(ctx: ServiceContext): Promise<LinkType[]> {
  const rows = await ctx.db.kysely.selectFrom('link_types').selectAll().orderBy('key').execute();
  return rows.map(toLinkType);
}

async function linkTypeRow(tx: Tx, ref: string) {
  const q = tx.selectFrom('link_types').selectAll();
  const row = isIdOf('linkType', ref)
    ? await q.where('id', '=', ref).executeTakeFirst()
    : await q.where('key', '=', ref.trim().toLowerCase()).executeTakeFirst();
  if (!row) {
    const keys = (await tx.selectFrom('link_types').select('key').execute()).map((r) => r.key);
    throw notFound('Link type', `${ref}" (known: ${keys.join(', ')})`.replace(/"$/, ''));
  }
  return row;
}

/** Links of an issue, each expressed from that issue's perspective ("blocks" vs "is blocked by"). */
export async function listIssueLinks(ctx: ServiceContext, issueRef: string): Promise<IssueLink[]> {
  const issue = await findIssueFor(ctx, ctx.db.kysely, issueRef, 'issue.view');
  // A link names the issue at its other end, so it's shown to those who can see that one.
  const visible = whereAllowed(await ctx.permissions.filter('issue.view'), {
    project: 'o.project_id',
    flags: { deleted: sql<boolean>`o.deleted_at is not null` },
  });
  return linksOf(ctx.db.kysely, issue.id, visible);
}

/** Links of an issue to live ones, those that `which` lets in. In it, `l` is the link and `o` the issue at the other end. */
async function linksOf(
  db: Kysely<Database>,
  issueId: string,
  which: RawBuilder<boolean>,
): Promise<IssueLink[]> {
  const rows = await db
    .selectFrom('issue_links as l')
    .innerJoin('link_types as t', 't.id', 'l.type_id')
    .innerJoin('issues as o', (join) =>
      join.on((eb) =>
        eb.or([
          eb.and([eb('l.source_id', '=', issueId), eb('o.id', '=', eb.ref('l.target_id'))]),
          eb.and([eb('l.target_id', '=', issueId), eb('o.id', '=', eb.ref('l.source_id'))]),
        ]),
      ),
    )
    .innerJoin('projects as p', 'p.id', 'o.project_id')
    .innerJoin('statuses as s', 's.id', 'o.status_id')
    .select([
      'l.id',
      'l.source_id',
      'l.created_at',
      't.key as type_key',
      't.outward_label',
      't.inward_label',
      'o.id as other_id',
      'o.number',
      'o.title',
      'p.key as project_key',
      's.id as status_id',
      's.name as status_name',
      's.category as status_category',
      's.color as status_color',
      's.position as status_position',
    ])
    .where((eb) => eb.or([eb('l.source_id', '=', issueId), eb('l.target_id', '=', issueId)]))
    .where('o.deleted_at', 'is', null)
    .where(which)
    .orderBy('t.key')
    .orderBy('l.created_at')
    .execute();
  return rows.map((r) => {
    const outward = r.source_id === issueId;
    return {
      id: r.id,
      type: r.type_key,
      direction: outward ? 'outward' : 'inward',
      label: outward ? r.outward_label : r.inward_label,
      issue: {
        id: r.other_id,
        key: formatIssueKey(r.project_key, r.number),
        title: r.title,
        status: {
          id: r.status_id,
          name: r.status_name,
          category: r.status_category,
          color: r.status_color,
          position: r.status_position,
        },
      },
      createdAt: r.created_at,
    };
  });
}

async function refOf(tx: Tx, id: string) {
  const r = await tx
    .selectFrom('issues as i')
    .innerJoin('projects as p', 'p.id', 'i.project_id')
    .select(['i.id', 'i.number', 'i.title', 'p.key'])
    .where('i.id', '=', id)
    .executeTakeFirstOrThrow();
  return { id: r.id, key: formatIssueKey(r.key, r.number), title: r.title };
}

/**
 * Links two issues. `direction: "outward"` reads "<issue> <type> <target>" (e.g. ENG-1 blocks ENG-2);
 * `inward` reverses it. Symmetric types (relates) are stored once regardless of direction. The actor must be able to
 * edit the first issue, and to see the other.
 */
export async function createLink(
  ctx: ServiceContext,
  issueRef: string,
  input: CreateLinkInput,
): Promise<IssueLink> {
  const data = parseInput(CreateLinkInputSchema, input);
  const [from, to] = [anIssue(issueRef), anIssue(data.target)];
  try {
    return await guardedWrite(ctx, {
      facts: async (db) => ({ issue: await factsOf(db, from), other: await factsOf(db, to) }),
      async decide({ issue, other }) {
        await requireOn(ctx, 'issue.view', issue, from);
        await requireOn(ctx, 'issue.edit', issue, from);
        await requireOn(ctx, 'issue.view', other, to);
      },
      async write(tx) {
        const issue = await rowOf(tx, from);
        const other = await rowOf(tx, to);
        if (issue.id === other.id) throw invalidRelation('An issue cannot link to itself');
        if (issue.deleted_at || other.deleted_at)
          throw invalidRelation('Cannot link deleted issues');
        const type = await linkTypeRow(tx, data.type);
        let [source, target] =
          data.direction === 'inward' ? [other.id, issue.id] : [issue.id, other.id];
        if (type.symmetric && source > target) [source, target] = [target, source];
        const existing = await tx
          .selectFrom('issue_links')
          .select('id')
          .where('type_id', '=', type.id)
          .where((eb) =>
            eb.or([
              eb.and([eb('source_id', '=', source), eb('target_id', '=', target)]),
              ...(type.symmetric
                ? [eb.and([eb('source_id', '=', target), eb('target_id', '=', source)])]
                : []),
            ]),
          )
          .executeTakeFirst();
        if (existing) throw conflict('These issues are already linked that way');
        const id = ctx.ids('issueLink');
        await tx
          .insertInto('issue_links')
          .values({
            id,
            type_id: type.id,
            source_id: source,
            target_id: target,
            created_by: ctx.actor.id,
            created_at: nowIso(ctx),
          })
          .execute();
        const link = {
          id,
          type: type.key,
          source: await refOf(tx, source),
          target: await refOf(tx, target),
        };
        await recordEvent(tx, ctx, 'link.created', {
          projectId: issue.project_id,
          issueId: source,
          data: { link },
        });
        const [created] = await linksOf(tx, issue.id, sql<boolean>`l.id = ${id}`);
        return created!;
      },
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('These issues are already linked that way');
    throw error;
  }
}

/**
 * Deletes a link. Like creating one, it needs write access to one end and read access to the other: the actor
 * must be able to see the link (both ends readable, else NOT_FOUND, as in link lists) and write at least one end.
 */
export async function deleteLink(ctx: ServiceContext, linkId: string): Promise<void> {
  const what: Named = { kind: 'Link', ref: linkId };
  await guardedWrite(ctx, {
    async facts(db) {
      const row = await linkRow(db, linkId);
      return (
        row && {
          source: { in: row.project_id, deleted: row.source_deleted_at !== null },
          target: { in: row.target_project_id, deleted: row.target_deleted_at !== null },
        }
      );
    },
    async decide(ends) {
      if (!ends) return requireOn(ctx, 'issue.view', null, what);
      // A link with a trashed end is there only for those who can see that end (ADR 0021): for anybody else it is
      // NOT_FOUND, as in link lists and events, rather than FORBIDDEN or UNAUTHENTICATED.
      await requireAction(ctx, 'issue.view', ends.source, what);
      await requireAction(ctx, 'issue.view', ends.target, what);
      if (!(await ctx.permissions.can('issue.edit', ends.source)))
        await requireAction(ctx, 'issue.edit', ends.target, what);
    },
    async write(tx) {
      const row = await linkRow(tx, linkId);
      if (!row) throw notFound('Link', linkId);
      const link = {
        id: row.id,
        type: row.key,
        source: await refOf(tx, row.source_id),
        target: await refOf(tx, row.target_id),
      };
      await tx.deleteFrom('issue_links').where('id', '=', row.id).execute();
      await recordEvent(tx, ctx, 'link.deleted', {
        projectId: row.project_id,
        issueId: row.source_id,
        data: { link },
      });
    },
  });
}

/** A link with what its two ends are in, and whether they are in the trash. */
async function linkRow(db: Kysely<Database>, id: string) {
  if (!isIdOf('issueLink', id)) return null;
  const row = await db
    .selectFrom('issue_links as l')
    .innerJoin('link_types as t', 't.id', 'l.type_id')
    .innerJoin('issues as s', 's.id', 'l.source_id')
    .innerJoin('issues as d', 'd.id', 'l.target_id')
    .select([
      'l.id',
      'l.source_id',
      'l.target_id',
      't.key',
      's.project_id',
      'd.project_id as target_project_id',
      's.deleted_at as source_deleted_at',
      'd.deleted_at as target_deleted_at',
    ])
    .where('l.id', '=', id)
    .executeTakeFirst();
  return row ?? null;
}
