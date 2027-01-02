import { type Filter, foldFilter, matches, type Question } from '@poietic-tech/access';
import { fromJson, sql, type Tx } from '@poietic-tech/issues-db';
import type { EventType, Page, TrackerEvent } from '@poietic-tech/issues-schema';
import { whereAllowed } from '../access/where-allowed.ts';
import { isAnonymous, type ServiceContext } from '../context.ts';
import { validationError } from '../errors.ts';
import { toUserOwner } from '../mappers.ts';

export interface ListEventsInput {
  /** Only events with `seq` greater than this (exclusive cursor). */
  after?: number | undefined;
  limit?: number | undefined;
  /** A project id (not a key): callers resolve refs first, checking access as they do. */
  project?: string | undefined;
  /** An issue id (not a key such as `ENG-1`): callers resolve refs first, checking access as they do. */
  issue?: string | undefined;
  types?: EventType[] | undefined;
  /** With `issue`: also include link events where the issue is the target. */
  includeLinksTo?: boolean | undefined;
}

function eventQuery(db: Tx) {
  return db
    .selectFrom('events as e')
    .leftJoin('users as u', 'u.id', 'e.actor_id')
    .leftJoin('users as o', 'o.id', 'u.owner_id')
    .selectAll('e')
    .select([
      'u.handle as u_handle',
      'u.name as u_name',
      'u.kind as u_kind',
      'u.avatar_url as u_avatar',
      'u.owner_id as u_owner_id',
      'o.handle as u_owner_handle',
    ]);
}

type EventRow = Awaited<ReturnType<ReturnType<typeof eventQuery>['execute']>>[number];

function toTrackerEvent(r: EventRow): TrackerEvent {
  return {
    seq: Number(r.seq),
    id: r.id,
    type: r.type as EventType,
    actorId: r.actor_id,
    actor:
      r.actor_id && r.u_handle
        ? {
            id: r.actor_id,
            handle: r.u_handle,
            name: r.u_name!,
            kind: r.u_kind!,
            avatarUrl: r.u_avatar,
            owner: toUserOwner(r.u_owner_id, r.u_owner_handle),
          }
        : null,
    projectId: r.project_id,
    issueId: r.issue_id,
    data: fromJson<Record<string, unknown>>(r.data, {}),
    createdAt: r.created_at,
  };
}

const isAboutPerson = (e: TrackerEvent) => e.type.startsWith('user.');

/**
 * Hides other users' emails in `user.*` events from those who may not see them (`person.see_email`), matching
 * `listUsers`. Events are shared by everyone who can see them, so the log must not reveal what the user list withholds.
 */
function withoutHiddenEmail(
  ctx: Pick<ServiceContext, 'actor'>,
  withEmail: Filter,
  event: TrackerEvent,
): TrackerEvent {
  if (!isAboutPerson(event)) return event;
  const user = event.data.user as { id?: string } | undefined;
  if (!user || matches(withEmail, { self: user.id === ctx.actor.id })) return event;
  const { email: _hidden, ...changes } = (event.data.changes ?? {}) as Record<string, unknown>;
  return {
    ...event,
    data: {
      ...event.data,
      user: { ...user, email: null },
      ...(event.data.changes !== undefined && { changes }),
    },
  };
}

/**
 * Redacts events for the viewer (`withoutHiddenEmail`) and drops a `user.updated` whose only change was the
 * email they cannot see: it would reach them as `changes: {}`.
 */
async function forViewer(
  ctx: Pick<ServiceContext, 'actor' | 'permissions'>,
  events: TrackerEvent[],
): Promise<TrackerEvent[]> {
  if (!events.some(isAboutPerson)) return events;
  const withEmail = await ctx.permissions.filter('person.see_email');
  return events.flatMap((e) => {
    const r = withoutHiddenEmail(ctx, withEmail, e);
    const emptied =
      r.type === 'user.updated' &&
      Object.keys((r.data.changes ?? {}) as object).length === 0 &&
      Object.keys((e.data.changes ?? {}) as object).length > 0;
    return emptied ? [] : [r];
  });
}

/** Ids of the two issues a `link.*` event connects. */
function linkEnds(event: TrackerEvent): string[] {
  const link = event.data.link as
    { source?: { id?: string }; target?: { id?: string } } | undefined;
  return [link?.source?.id, link?.target?.id].filter((id): id is string => typeof id === 'string');
}

/** What of the event log a viewer may see: on which rows each of these actions is allowed. */
export interface EventFilters {
  /** `project.view`: whose events they get at all. */
  project: Filter;
  /** `project.edit`: where they also get events of an attachment that was deleted. */
  write: Filter;
  /** `issue.view` */
  issue: Filter;
  /** `comment.view` */
  comment: Filter;
  /** `attachment.view` */
  attachment: Filter;
}

/** Asks what the viewer may see now. A live stream keeps the answer until something says that it may have changed. */
export async function eventFilters(
  ctx: Pick<ServiceContext, 'permissions'>,
): Promise<EventFilters> {
  const filters = await ctx.permissions.filters([
    'project.view',
    'project.edit',
    'issue.view',
    'comment.view',
    'attachment.view',
  ]);
  return {
    project: filters['project.view'],
    write: filters['project.edit'],
    issue: filters['issue.view'],
    comment: filters['comment.view'],
    attachment: filters['attachment.view'],
  };
}

/** Whether the viewer gets events of this project. */
export const seesProject = (filters: EventFilters, projectId: string): boolean =>
  matches(filters.project, { in: projectId });

const allOf = (f: EventFilters) => [f.project, f.write, f.issue, f.comment, f.attachment];

/** An administrator, or whoever has the same access: they get the log as it is. */
const seesEverything = (f: EventFilters) => allOf(f).every((filter) => filter === true);

/** Whether the filter lets a row through whatever these facts of it are. */
function inAnyCase(filter: Filter, row: Question, facts: string[]): boolean {
  const [fact, ...others] = facts;
  if (fact === undefined) return matches(filter, row);
  return [true, false].every((is) => inAnyCase(filter, { ...row, [fact]: is }, others));
}

/**
 * Whether the viewer sees all there is in a project, deleted content included. Its events then need no lookup, and
 * stay whole even if what they are about is gone for good.
 */
const seesAllOf = (f: EventFilters, projectId: string) =>
  matches(f.write, { in: projectId }) &&
  inAnyCase(f.issue, { in: projectId }, ['deleted']) &&
  inAnyCase(f.comment, { in: projectId, author: null }, ['removed', 'issue.deleted']) &&
  inAnyCase(f.attachment, { in: projectId, uploader: null }, [
    'on_removed_comment',
    'issue.deleted',
  ]);

type IssueRef = { id?: string } | null | undefined;

/** Ids an event's content depends on, looked up in one batch per table by `applyContentRules`. */
function contentRefs(e: TrackerEvent, restricted: boolean) {
  const issues: string[] = [];
  const comments: string[] = [];
  const attachments: string[] = [];
  if (e.type.startsWith('link.')) issues.push(...linkEnds(e));
  if (restricted) {
    if (e.issueId) issues.push(e.issueId);
    if (e.type.startsWith('issue.')) {
      const parent = (e.data.issue as { parentId?: string | null } | undefined)?.parentId;
      if (parent) issues.push(parent);
      const change = (e.data.changes as { parent?: { from: IssueRef; to: IssueRef } } | undefined)
        ?.parent;
      for (const ref of [change?.from, change?.to]) if (ref?.id) issues.push(ref.id);
    }
    const comment = (e.data.comment as IssueRef)?.id;
    if (e.type.startsWith('comment.') && comment) comments.push(comment);
    const attachment = (e.data.attachment as IssueRef)?.id;
    if (e.type.startsWith('attachment.') && attachment) attachments.push(attachment);
  }
  return { issues, comments, attachments };
}

function withoutKey<T extends Record<string, unknown>>(record: T, key: string): T {
  const { [key]: _dropped, ...rest } = record;
  return rest as T;
}

/**
 * A content-free `issue.deleted` or `attachment.deleted`: the issue's id and key, and the attachment's id, which is
 * all a client needs to drop the row from an open view. Dropped when the ids are missing.
 */
function tombstone(e: TrackerEvent): TrackerEvent[] {
  const issue = e.data.issue as { id?: string; key?: string } | undefined;
  const attachment = (e.data.attachment as IssueRef)?.id;
  if (!issue?.id || !issue.key || (e.type === 'attachment.deleted' && !attachment)) return [];
  return [
    {
      ...e,
      data: {
        issue: { id: issue.id, key: issue.key },
        ...(e.type === 'attachment.deleted' && { attachment: { id: attachment } }),
      },
    },
  ];
}

/**
 * The per-viewer rules that depend on the current state of issues, comments and attachments, applied to a batch
 * of already project-filtered events with one lookup per table (shared by `listEvents` and the live stream, so
 * replay and live agree):
 *
 * - Link events name both issues, so the viewer must see both (`issue.view`); a link event whose two ends cannot both
 *   be resolved is hidden (fails closed on malformed data or permanently deleted ends).
 * - Who doesn't see everything in a project (`seesAllOf`; with today's rules that is who can't write there, because
 *   deleted content needs that, ADR 0021 follow-up) gets what the filters let through as things are now. Events of an
 *   issue that is hidden (or permanently deleted) are dropped, and so are link events with a hidden end; comment events
 *   of a hidden comment keep their place in the activity but lose the body; attachment events of a hidden attachment,
 *   and below `project.edit` of a deleted one, are dropped (their filename, size and hash identify the file, and there
 *   is nothing left to show); a hidden parent is cut from issue snapshots, and a `changes.parent` that names a hidden
 *   issue is left out of `changes` (one from a hidden parent to a visible one becomes `{ from: null, to }`).
 * - With `tombstones` (the live stream), the dropped `issue.deleted` and `attachment.deleted` events arrive instead
 *   as tombstones that carry only ids and the issue key, so readers' open views can drop the row. An
 *   `attachment.deleted` of a hidden issue is still dropped: that issue's own tombstone covers it.
 */
async function applyContentRules(
  db: Tx,
  events: TrackerEvent[],
  filters: EventFilters,
  tombstones: boolean,
): Promise<TrackerEvent[]> {
  if (seesEverything(filters)) return events;
  const projectIds = new Set(events.flatMap((e) => e.projectId ?? []));
  const whole = new Set([...projectIds].filter((id) => seesAllOf(filters, id)));
  const isWhole = (e: TrackerEvent) => e.projectId !== null && whole.has(e.projectId);
  const refs = events.map((e) => contentRefs(e, !isWhole(e)));
  const unique = (pick: (r: (typeof refs)[number]) => string[]) => [...new Set(refs.flatMap(pick))];
  const issueIds = unique((r) => r.issues);
  const commentIds = unique((r) => r.comments);
  const attachmentIds = unique((r) => r.attachments);
  const issues = new Map(
    (issueIds.length
      ? await db
          .selectFrom('issues')
          .select(['id', 'project_id', 'deleted_at'])
          .where('id', 'in', issueIds)
          .execute()
      : []
    ).map((r) => [r.id, r]),
  );
  const comments = new Map(
    (commentIds.length
      ? await db
          .selectFrom('comments as c')
          .innerJoin('issues as i', 'i.id', 'c.issue_id')
          .select(['c.id', 'i.project_id', 'c.author_id', 'c.deleted_at'])
          .select('i.deleted_at as issue_deleted_at')
          .where('c.id', 'in', commentIds)
          .execute()
      : []
    ).map((r) => [r.id, r]),
  );
  const attachments = new Map(
    (attachmentIds.length
      ? await db
          .selectFrom('attachments as a')
          .innerJoin('issues as i', 'i.id', 'a.issue_id')
          .leftJoin('comments as c', 'c.id', 'a.comment_id')
          .select(['a.id', 'i.project_id', 'a.uploader_id', 'a.deleted_at'])
          .select(['c.deleted_at as comment_deleted_at', 'i.deleted_at as issue_deleted_at'])
          .where('a.id', 'in', attachmentIds)
          .execute()
      : []
    ).map((r) => [r.id, r]),
  );
  // What is permanently deleted has no row, and is never visible.
  const visibleIssue = (id: string) => {
    const row = issues.get(id);
    return (
      row !== undefined &&
      matches(filters.issue, { in: row.project_id, deleted: row.deleted_at !== null })
    );
  };
  const visibleComment = (id: string) => {
    const row = comments.get(id);
    return (
      row !== undefined &&
      matches(filters.comment, {
        in: row.project_id,
        author: row.author_id,
        removed: row.deleted_at !== null,
        'issue.deleted': row.issue_deleted_at !== null,
      })
    );
  };
  const visibleAttachment = (id: string) => {
    const row = attachments.get(id);
    return (
      row !== undefined &&
      (row.deleted_at === null || matches(filters.write, { in: row.project_id })) &&
      matches(filters.attachment, {
        in: row.project_id,
        uploader: row.uploader_id,
        on_removed_comment: row.comment_deleted_at !== null,
        'issue.deleted': row.issue_deleted_at !== null,
      })
    );
  };
  const hiddenParent = (ref: IssueRef) => (ref?.id && !visibleIssue(ref.id) ? null : ref);

  return events.flatMap((e): TrackerEvent[] => {
    if (e.type.startsWith('link.')) {
      const ends = linkEnds(e);
      if (ends.length !== 2 || !ends.every(visibleIssue)) return [];
    }
    if (isWhole(e)) return [e];
    if (e.issueId && !visibleIssue(e.issueId))
      return tombstones && e.type === 'issue.deleted' ? tombstone(e) : [];
    if (e.type.startsWith('attachment.')) {
      const id = (e.data.attachment as IssueRef)?.id;
      if (id && visibleAttachment(id)) return [e];
      return tombstones && e.type === 'attachment.deleted' ? tombstone(e) : [];
    }
    if (e.type.startsWith('comment.')) {
      const comment = e.data.comment as { id?: string; deletedAt?: string | null } | undefined;
      if (!comment?.id || visibleComment(comment.id)) return [e];
      const deletedAt = comments.get(comment.id)?.deleted_at ?? comment.deletedAt ?? null;
      return [
        {
          ...e,
          data: {
            ...e.data,
            comment: { ...comment, body: '', deletedAt },
          },
        },
      ];
    }
    if (e.type.startsWith('issue.')) {
      const issue = e.data.issue as { parentId?: string | null; parent?: IssueRef } | undefined;
      const changes = e.data.changes as Record<string, { from: unknown; to: unknown }> | undefined;
      const cutParent = !!issue?.parentId && !visibleIssue(issue.parentId);
      const change = changes?.parent as { from: IssueRef; to: IssueRef } | undefined;
      const cutFrom = !!change && hiddenParent(change.from) !== change.from;
      const cutTo = !!change && hiddenParent(change.to) !== change.to;
      if (!cutParent && !cutFrom && !cutTo) return [e];
      // A parent change whose new parent is hidden is left out: with that end cut it would read as a change
      // that never happened (e.g. "removed the parent"), and so is one from a hidden parent to none. A move from
      // a hidden parent to a visible one keeps the visible end as `{ from: null, to }`. The other changes stay.
      const parentChange =
        cutTo || (cutFrom && !change!.to)
          ? withoutKey(changes!, 'parent')
          : cutFrom
            ? { ...changes!, parent: { from: null, to: change!.to } }
            : changes;
      return [
        {
          ...e,
          data: {
            ...e.data,
            ...(cutParent && { issue: { ...issue, parentId: null, parent: null } }),
            ...((cutFrom || cutTo) && { changes: parentChange }),
          },
        },
      ];
    }
    return [e];
  });
}

/** The same text for filters that let the same rows through, in whatever order their ids were read. */
const keyOf = (filter: Filter): string =>
  foldFilter<string>(filter, {
    always: 'yes',
    never: 'no',
    all: (of) => `all(${of.join(';')})`,
    any: (of) => `any(${of.join(';')})`,
    in: (ids) => `in(${[...ids].sort().join(',')})`,
    fact: (name, is) => `${name}=${is}`,
    person: (name, oneOf) => `${name}:${[...oneOf].sort().join(',')}`,
  });

/**
 * Shares `applyContentRules` between viewers with the same filters. The live stream hands every event to every
 * connection, so many viewers with the same access (anonymous visitors of a public project, say) filter the same run
 * of events at the same moment; with a memo they share one set of lookups instead of each running their own.
 *
 * Only lookups still in flight are shared: an entry is dropped as soon as it settles, so a viewer who gets to a
 * run later reads the current state again, exactly as it would without the memo.
 */
export class ContentRulesMemo {
  readonly #inFlight = new Map<string, Promise<TrackerEvent[]>>();

  /** `applyContentRules` for project events (they do not depend on the viewer beyond their access). */
  apply(
    db: Tx,
    events: TrackerEvent[],
    filters: EventFilters,
    tombstones: boolean,
  ): Promise<TrackerEvent[]> {
    const key = [tombstones, ...allOf(filters).map(keyOf), events.map((e) => e.seq).join(',')].join(
      '|',
    );
    const shared = this.#inFlight.get(key);
    if (shared) return shared;
    const run = applyContentRules(db, events, filters, tombstones);
    this.#inFlight.set(key, run);
    const settle = () => this.#inFlight.delete(key);
    run.then(settle, settle);
    return run;
  }

  /** Lookups in flight (for tests). */
  get size(): number {
    return this.#inFlight.size;
  }
}

export interface EventFilterOptions {
  /** `eventFilters` of the viewer, to reuse an answer; asked for here when left out. */
  filters?: EventFilters | undefined;
  /**
   * Who doesn't see deleted content receives `issue.deleted` and `attachment.deleted` as tombstones (see
   * `applyContentRules`) instead of not at all. The live stream sets this; `GET /events` and issue activity do not.
   */
  tombstones?: boolean | undefined;
  /** Shares the content lookups with other viewers of the same access (`ContentRulesMemo`). */
  memo?: ContentRulesMemo | undefined;
}

/**
 * Applies `listEvents`' per-viewer rules to events read some other way (the live stream reads every event as
 * the system actor and fans it out): only projects that they can see, project-less (`user.*`) events only for signed-in
 * viewers, user events redacted, and links and deleted content by `applyContentRules`.
 */
export async function filterEventsForViewer(
  ctx: ServiceContext,
  events: TrackerEvent[],
  options: EventFilterOptions = {},
): Promise<TrackerEvent[]> {
  const filters = options.filters ?? (await eventFilters(ctx));
  const signedIn = !isAnonymous(ctx);
  const visible = await forViewer(
    ctx,
    events.filter((e) => (e.projectId === null ? signedIn : seesProject(filters, e.projectId))),
  );
  const tombstones = options.tombstones ?? false;
  if (!options.memo) return applyContentRules(ctx.db.kysely, visible, filters, tombstones);
  // The content rules pass project-less (`user.*`) events through, and those are the only ones redacted per viewer,
  // so the project events alone go through the shared memo and the viewer's own `user.*` events are merged back.
  const ruled = await options.memo.apply(
    ctx.db.kysely,
    visible.filter((e) => e.projectId !== null),
    filters,
    tombstones,
  );
  const bySeq = new Map(ruled.map((e) => [e.seq, e]));
  return visible.flatMap((e) => {
    if (e.projectId === null) return [e];
    const kept = bySeq.get(e.seq);
    return kept ? [kept] : [];
  });
}

/** Loads events by seq (in seq order); missing seqs are skipped. */
export async function getEventsBySeq(db: Tx, seqs: number[]): Promise<TrackerEvent[]> {
  if (seqs.length === 0) return [];
  const rows = await eventQuery(db).where('e.seq', 'in', seqs).orderBy('e.seq').execute();
  return rows.map(toTrackerEvent);
}

/**
 * Reads the event log in commit order. `seq` increases in commit order (ADR 0003), so polling
 * `after=<last seq seen>` never misses an event. `nextCursor` is the last seq as a string. The live stream's
 * replay passes `tombstones`, so it matches what the stream delivers live.
 */
export async function listEvents(
  ctx: ServiceContext,
  input: ListEventsInput = {},
  options: Pick<EventFilterOptions, 'tombstones'> = {},
): Promise<Page<TrackerEvent>> {
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 1000);
  if (input.after !== undefined && (!Number.isInteger(input.after) || input.after < 0))
    throw validationError('after must be a non-negative integer');
  let q = eventQuery(ctx.db.kysely)
    .orderBy('e.seq')
    .limit(limit + 1);
  if (input.after !== undefined) q = q.where('e.seq', '>', input.after);
  const visible = whereAllowed(await ctx.permissions.filter('project.view'), {
    project: 'e.project_id',
  });
  q = q.where(
    isAnonymous(ctx)
      ? sql<boolean>`(e.project_id is not null and ${visible})`
      : sql<boolean>`(e.project_id is null or ${visible})`, // `user.*` events have no project
  );
  if (input.project) q = q.where('e.project_id', '=', input.project);
  if (input.types?.length) q = q.where('e.type', 'in', input.types);
  if (input.issue) {
    const issueId = input.issue;
    q = input.includeLinksTo
      ? q.where((eb) =>
          eb.or([
            eb('e.issue_id', '=', issueId),
            eb.and([
              eb('e.type', 'in', ['link.created', 'link.deleted']),
              eb(sql`cast(e.data as text)`, 'like', `%"${issueId}"%`),
            ]),
          ]),
        )
      : q.where('e.issue_id', '=', issueId);
  }
  const rows = await q.execute();
  const page = rows.slice(0, limit);
  const events = await forViewer(ctx, page.map(toTrackerEvent));
  // Asked after the page was read, so that what was hidden since isn't shown.
  const filters = await eventFilters(ctx);
  return {
    data: await applyContentRules(ctx.db.kysely, events, filters, options.tombstones ?? false),
    nextCursor: rows.length > limit ? String(page.at(-1)!.seq) : null,
  };
}

/** Highest committed event seq (0 when the log is empty). */
export async function latestEventSeq(ctx: Pick<ServiceContext, 'db'>): Promise<number> {
  const row = await ctx.db.kysely
    .selectFrom('events')
    .select((eb) => eb.fn.max('seq').as('seq'))
    .executeTakeFirst();
  return Number(row?.seq ?? 0);
}
