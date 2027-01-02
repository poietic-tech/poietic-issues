import { isDeepStrictEqual } from 'node:util';
import type { Db } from '@poietic-tech/issues-db';
import type { EventType, TrackerEvent } from '@poietic-tech/issues-schema';
import { type Actor, ANONYMOUS_ACTOR, SYSTEM_ACTOR } from '../context.ts';

/**
 * Test helper: the viewers and events of `event-filters.fixture.json`. Everything in it is written out, ids and times as
 * well, so that what was recorded stays comparable: a service that changes can't change this world.
 */

const NOW = '2026-01-01T00:00:00.000Z';
const TRASHED = '2026-01-02T00:00:00.000Z';
const times = { created_at: NOW, updated_at: NOW };
const stamps = { createdAt: NOW, updatedAt: NOW };

type Role = 'viewer' | 'editor' | 'manager';

/** `pub` is public. The others are private, and in `oth` nobody has a role. */
const PROJECTS = ['pub', 'prv', 'oth'] as const;
type Project = (typeof PROJECTS)[number];

interface Viewer {
  actor: Actor;
  /** Roles on `pub` and `prv`. */
  roles?: [Role | null, Role | null];
  owner?: string;
  inherits?: boolean;
}

const person = (name: string, more: Partial<Actor> = {}): Actor => ({
  id: `usr_${name}`,
  handle: name,
  name,
  kind: 'human',
  role: 'member',
  groups: [],
  ...more,
});
const bot = (name: string, owner: string, inherits: boolean, roles?: Viewer['roles']): Viewer => ({
  actor: person(name, { kind: 'agent' }),
  owner: `usr_${owner}`,
  inherits,
  roles,
});

/** The actors of the access matrix, then those whose access comes another way. */
export const VIEWERS: Record<string, Viewer> = {
  admin: { actor: person('admin', { role: 'admin' }) },
  manager: { actor: person('manager'), roles: ['manager', 'manager'] },
  editor: { actor: person('editor'), roles: ['editor', 'editor'] },
  viewer: { actor: person('viewer'), roles: ['viewer', 'viewer'] },
  nonMember: { actor: person('nonMember') },
  anonymous: { actor: ANONYMOUS_ACTOR },
  removed: { actor: person('removed') }, // its memberships are taken away again below
  system: { actor: SYSTEM_ACTOR },
  editsOne: { actor: person('editsOne'), roles: ['editor', 'viewer'] },
  inGroup: { actor: person('inGroup', { groups: ['team'] }) }, // `team` edits `prv`
  heirOfEditor: bot('heirOfEditor', 'editor', true, [null, 'viewer']),
  heirOfAdmin: bot('heirOfAdmin', 'admin', true),
  heirOfGroup: bot('heirOfGroup', 'inGroup', true),
  ownedOnly: bot('ownedOnly', 'editor', false),
};

/** An issue of each project, by what became of it. `purged` has no row any more. */
const ISSUES = ['live', 'trashed', 'purged', 'other', 'inTrashed', 'inPurged', 'inLive'] as const;
type IssueName = (typeof ISSUES)[number];
const PARENT: Partial<Record<IssueName, IssueName>> = {
  inTrashed: 'trashed',
  inPurged: 'purged',
  inLive: 'live',
};

const issueId = (p: Project, name: IssueName) => `iss_${p}_${name}`;
const refOf = (p: Project, name: IssueName) => ({
  id: issueId(p, name),
  key: `${p.toUpperCase()}-${ISSUES.indexOf(name) + 1}`,
  title: `${name} in ${p}`,
});
const summary = (name: string) => ({
  id: `usr_${name}`,
  handle: name,
  name,
  kind: 'human',
  avatarUrl: null,
  owner: null,
});

function issue(p: Project, name: IssueName, parent = PARENT[name]) {
  const ref = refOf(p, name);
  return {
    ...ref,
    number: ISSUES.indexOf(name) + 1,
    projectId: `prj_${p}`,
    description: 'text',
    statusId: `sts_${p}`,
    status: { id: `sts_${p}`, name: 'Todo', category: 'unstarted', color: '#e2e2e2', position: 0 },
    typeId: null,
    type: null,
    priority: 0,
    assigneeId: null,
    assignee: null,
    creatorId: 'usr_admin',
    creator: summary('admin'),
    parentId: parent ? issueId(p, parent) : null,
    parent: parent ? refOf(p, parent) : null,
    repo: null,
    labelIds: [],
    labels: [],
    estimate: null,
    dueDate: null,
    rank: 'a0',
    customFields: {},
    metadata: {},
    commentCount: 0,
    childCount: 0,
    version: 1,
    ...stamps,
    startedAt: null,
    completedAt: null,
    canceledAt: null,
    deletedAt: null,
  };
}

/** Comments of each project: the issue that they are on, and what became of them. */
const COMMENTS = {
  live: ['live', 'there'],
  removed: ['live', 'removed'],
  gone: ['live', 'no row'],
  onTrashed: ['trashed', 'there'],
} as const satisfies Record<string, readonly [IssueName, string]>;

/** Attachments likewise, with the comment that they are on. */
const ATTACHMENTS = {
  live: ['live', null, 'there'],
  onComment: ['live', 'live', 'there'],
  onRemoved: ['live', 'removed', 'there'],
  deleted: ['live', null, 'removed'],
  gone: ['live', null, 'no row'],
  onTrashed: ['trashed', null, 'there'],
  deletedOnTrashed: ['trashed', null, 'removed'],
} as const satisfies Record<string, readonly [IssueName, keyof typeof COMMENTS | null, string]>;

export interface WorldEvent {
  type: EventType;
  projectId: string | null;
  issueId: string | null;
  data: Record<string, unknown>;
  /** No service writes an event like this one: something that it should have is missing. */
  malformed?: boolean;
}

function projectEvents(p: Project): Record<string, WorldEvent> {
  const projectId = `prj_${p}`;
  const events: Record<string, WorldEvent> = {};
  const add = (
    name: string,
    type: EventType,
    data: Record<string, unknown>,
    on: IssueName | null = null,
    malformed = false,
  ) => {
    events[`${p}: ${type}, ${name}`] = {
      type,
      projectId,
      issueId: on && issueId(p, on),
      data,
      ...(malformed && { malformed }),
    };
  };
  const ref = (name: IssueName) => refOf(p, name);

  for (const name of ISSUES) add(name, 'issue.created', { issue: issue(p, name) }, name);
  const title = { title: { from: 'a', to: 'b' } };
  for (const name of ['live', 'trashed', 'inTrashed'] as const)
    add(name, 'issue.updated', { issue: issue(p, name), changes: title }, name);
  for (const [from, to] of [
    ['live', 'other'],
    ['live', 'trashed'],
    ['live', null],
    ['trashed', 'live'],
    ['trashed', 'purged'],
    ['trashed', null],
    ['purged', 'live'],
    [null, 'live'],
    [null, 'trashed'],
  ] as const)
    for (const [name, more] of [
      ['', {}],
      [' and title', title],
    ] as const) {
      const changes = { parent: { from: from && ref(from), to: to && ref(to) }, ...more };
      const now = issue(p, 'inLive', to ?? undefined);
      add(
        `parent from ${from} to ${to}${name}`,
        'issue.updated',
        { issue: { ...now, ...(to === null && { parentId: null, parent: null }) }, changes },
        'inLive',
      );
    }
  for (const name of ['live', 'trashed', 'inTrashed'] as const)
    add(name, 'issue.deleted', { issue: issue(p, name) }, name);
  add('purged', 'issue.deleted', { issue: issue(p, 'purged'), permanent: true }, 'purged');
  add('without a key', 'issue.deleted', { issue: { id: issueId(p, 'trashed') } }, 'trashed', true);
  add('without an issue', 'issue.deleted', {}, 'trashed', true);
  for (const name of ['live', 'trashed', 'purged'] as const)
    add(name, 'issue.restored', { issue: issue(p, name) }, name);

  const commentTypes = ['comment.created', 'comment.updated', 'comment.deleted'] as const;
  for (const [name, [on, state]] of Object.entries(COMMENTS))
    for (const type of commentTypes) {
      const comment = {
        id: `cmt_${p}_${name}`,
        issueId: issueId(p, on),
        authorId: 'usr_editor',
        author: summary('editor'),
        parentCommentId: null,
        body: `what ${name} says`,
        ...stamps,
        editedAt: null,
        deletedAt: type === 'comment.deleted' && state !== 'there' ? TRASHED : null,
      };
      add(name, type, { comment, issue: ref(on) }, on);
    }
  add('without a comment', 'comment.created', { issue: ref('live') }, 'live', true);

  const link = (source: unknown, target: unknown) => ({
    link: { id: `lnk_${p}`, type: 'relates', source, target },
  });
  for (const type of ['link.created', 'link.deleted'] as const) {
    add('both live', type, link(ref('live'), ref('other')), 'live');
    add('to trashed', type, link(ref('live'), ref('trashed')), 'live');
    add('from trashed', type, link(ref('trashed'), ref('live')), 'trashed');
    add('to purged', type, link(ref('live'), ref('purged')), 'live');
    for (const q of PROJECTS.filter((other) => other !== p))
      for (const name of ['live', 'trashed'] as const)
        add(`to ${name} in ${q}`, type, link(ref('live'), refOf(q, name)), 'live');
  }
  add('with one end', 'link.created', { link: { source: ref('live') } }, 'live', true);
  add('without a link', 'link.created', {}, 'live', true);

  for (const type of ['attachment.created', 'attachment.deleted'] as const) {
    for (const [name, [on, commentOf, state]] of Object.entries(ATTACHMENTS)) {
      const attachment = {
        id: `att_${p}_${name}`,
        issueId: issueId(p, on),
        commentId: commentOf && `cmt_${p}_${commentOf}`,
        uploader: summary('editor'),
        filename: `${name}.txt`,
        contentType: 'text/plain',
        size: 2,
        sha256: 'aa',
        url: `/api/v1/attachments/att_${p}_${name}/content`,
        createdAt: NOW,
        deletedAt: type === 'attachment.deleted' && state !== 'there' ? TRASHED : null,
      };
      add(name, type, { attachment, issue: ref(on) }, on);
    }
    add('without an attachment', type, { issue: ref('live') }, 'live', true);
  }

  const project = {
    id: projectId,
    key: p.toUpperCase(),
    name: p,
    description: '',
    visibility: p === 'pub' ? 'public' : 'private',
    repos: [],
    defaultTypeId: null,
    ...stamps,
    archivedAt: null,
  };
  const changes = { name: { from: 'a', to: 'b' } };
  const own = { id: `x_${p}`, projectId, name: 'x', color: '#ff0000', position: 0, ...stamps };
  const member = { user: summary('viewer'), role: 'viewer', ...stamps };
  const grant = { group: 'team', role: 'editor', ...stamps };
  const named = { id: projectId, key: project.key };
  const repo = {
    id: `rpo_${p}`,
    owner: 'acme',
    name: 'app',
    fullName: 'acme/app',
    url: 'https://github.com/acme/app',
    createdAt: NOW,
  };
  const { position: _position, ...label } = { ...own, description: '' };
  const field = {
    id: `fld_${p}`,
    projectId,
    key: 'tier',
    name: 'Tier',
    description: '',
    type: 'text',
    config: {},
    position: 0,
    options: [],
    ...stamps,
    archivedAt: null,
  };
  const status = { ...own, category: 'started' };
  add('', 'project.created', { project });
  add('', 'project.updated', { project, changes });
  add('made private', 'project.updated', {
    project,
    changes: { visibility: { from: 'public', to: 'private' } },
  });
  add('', 'project.member_added', { member });
  add('', 'project.member_changed', { member, previousRole: 'editor' });
  add('', 'project.member_removed', { member });
  add('', 'project.group_grant_added', { project: named, grant });
  add('', 'project.group_grant_changed', { project: named, grant, previousRole: 'viewer' });
  add('', 'project.group_grant_removed', { project: named, grant });
  add('', 'project.repo_added', { repo });
  add('', 'project.repo_removed', { repo });
  add('', 'status.created', { status });
  add('', 'status.updated', { status, changes });
  add('', 'status.deleted', { status });
  add('', 'issue_type.created', { issueType: own });
  add('', 'issue_type.updated', { issueType: own, changes });
  add('', 'issue_type.deleted', { issueType: own });
  add('', 'label.created', { label });
  add('', 'label.updated', { label, changes });
  add('', 'label.deleted', { label });
  add('', 'field.created', { field });
  add('', 'field.updated', { field, changes });
  add('', 'field.deleted', { field });
  return events;
}

/** Events about people, which are in no project. */
function userEvents(): Record<string, WorldEvent> {
  const events: Record<string, WorldEvent> = {};
  const email = { email: { from: 'old@example.com', to: 'new@example.com' } };
  const name = { name: { from: 'a', to: 'b' } };
  const add = (what: string, type: EventType, data: Record<string, unknown>, malformed = false) => {
    events[`${type}, ${what}`] = {
      type,
      projectId: null,
      issueId: null,
      data,
      ...(malformed && { malformed }),
    };
  };
  for (const who of ['admin', 'viewer', 'nonMember', 'heirOfAdmin']) {
    const user = {
      ...summary(who),
      email: `${who}@example.com`,
      role: 'member',
      ...stamps,
      deactivatedAt: null,
      ownerId: null,
      inheritsOwnerAccess: false,
    };
    add(who, 'user.created', { user });
    add(`${who}'s email`, 'user.updated', { user, changes: email });
    add(`${who}'s name`, 'user.updated', { user, changes: name });
    add(`${who}'s email and name`, 'user.updated', { user, changes: { ...email, ...name } });
    add(`nothing of ${who}`, 'user.updated', { user, changes: {} });
    add(`${who}, without changes`, 'user.updated', { user });
  }
  add('without a user', 'user.updated', { changes: email }, true);
  return events;
}

/** Every case that changes what somebody is shown, by name, in the order of the log. */
export const EVENTS: Record<string, WorldEvent> = Object.assign(
  {},
  ...PROJECTS.map(projectEvents),
  userEvents(),
) as Record<string, WorldEvent>;

/** Writes the world to an empty database. The first of `EVENTS` has the id `evt_0`. */
export async function createEventWorld({ kysely: db }: Db): Promise<void> {
  // Owners before their agents, whose rows name them.
  const people = Object.values(VIEWERS).filter(({ actor }) => actor.kind !== 'anonymous');
  for (const { actor, owner, inherits } of people) {
    const { id, handle, name, kind, role } = actor;
    await db
      .insertInto('users')
      .values({
        id,
        handle: handle.toLowerCase(),
        name,
        email: null,
        kind: kind as 'human' | 'agent' | 'system',
        role,
        avatar_url: null,
        ...times,
        deactivated_at: null,
        owner_id: owner ?? null,
        inherits_owner_access: inherits ?? false,
      })
      .execute();
  }
  // Where the tracker knows the groups of an agent's owner from.
  await db
    .insertInto('sessions')
    .values({
      id: 'session',
      user_id: 'usr_inGroup',
      created_at: NOW,
      expires_at: TRASHED,
      groups: JSON.stringify(['team']),
    })
    .execute();

  for (const p of PROJECTS) {
    const project_id = `prj_${p}`;
    await db
      .insertInto('projects')
      .values({
        id: project_id,
        key: p.toUpperCase(),
        name: p,
        description: '',
        visibility: p === 'pub' ? 'public' : 'private',
        next_issue_number: ISSUES.length + 1,
        ...times,
        archived_at: null,
        default_type_id: null,
      })
      .execute();
    await db
      .insertInto('statuses')
      .values({
        id: `sts_${p}`,
        project_id,
        name: 'Todo',
        category: 'unstarted',
        color: '#e2e2e2',
        position: 0,
        ...times,
      })
      .execute();
    for (const name of ISSUES) {
      if (name === 'purged') continue;
      const parent = PARENT[name];
      await db
        .insertInto('issues')
        .values({
          id: issueId(p, name),
          project_id,
          number: ISSUES.indexOf(name) + 1,
          title: `${name} in ${p}`,
          description: 'text',
          status_id: `sts_${p}`,
          type_id: null,
          priority: 0,
          assignee_id: null,
          creator_id: 'usr_admin',
          parent_id: parent && parent !== 'purged' ? issueId(p, parent) : null,
          repo_id: null,
          estimate: null,
          due_date: null,
          rank: 'a0',
          metadata: '{}',
          version: 1,
          ...times,
          started_at: null,
          completed_at: null,
          canceled_at: null,
          deleted_at: name === 'trashed' ? TRASHED : null,
        })
        .execute();
    }
    for (const [name, [on, state]] of Object.entries(COMMENTS))
      if (state !== 'no row')
        await db
          .insertInto('comments')
          .values({
            id: `cmt_${p}_${name}`,
            issue_id: issueId(p, on),
            author_id: 'usr_editor',
            parent_comment_id: null,
            body: `what ${name} says`,
            ...times,
            edited_at: null,
            deleted_at: state === 'removed' ? TRASHED : null,
          })
          .execute();
    for (const [name, [on, commentOf, state]] of Object.entries(ATTACHMENTS))
      if (state !== 'no row')
        await db
          .insertInto('attachments')
          .values({
            id: `att_${p}_${name}`,
            issue_id: issueId(p, on),
            comment_id: commentOf && `cmt_${p}_${commentOf}`,
            uploader_id: 'usr_editor',
            filename: `${name}.txt`,
            content_type: 'text/plain',
            size: 2,
            sha256: 'aa',
            storage_key: `${p}/${name}`,
            created_at: NOW,
            deleted_at: state === 'removed' ? TRASHED : null,
          })
          .execute();
  }

  const members = Object.values(VIEWERS).flatMap(({ actor, roles }) =>
    (roles ?? (actor.handle === 'removed' ? ['manager' as const, 'manager' as const] : [])).flatMap(
      (role, i) => (role ? [{ user_id: actor.id, project_id: `prj_${PROJECTS[i]!}`, role }] : []),
    ),
  );
  for (const row of members)
    await db
      .insertInto('project_members')
      .values({ ...row, ...times })
      .execute();
  await db.deleteFrom('project_members').where('user_id', '=', 'usr_removed').execute();
  await db
    .insertInto('project_group_grants')
    .values({ project_id: 'prj_prv', group_slug: 'team', role: 'editor', ...times })
    .execute();

  for (const [i, event] of Object.values(EVENTS).entries())
    await db
      .insertInto('events')
      .values({
        id: `evt_${i}`,
        type: event.type,
        actor_id: 'usr_admin',
        project_id: event.projectId,
        issue_id: event.issueId,
        data: JSON.stringify(event.data),
        created_at: NOW,
      })
      .execute();
}

/** What a viewer gets of an event: all of it, nothing, or it with these values in these places. */
type Gets = 'all' | 'nothing' | Record<string, unknown>;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Where `after` isn't `before`. */
function difference(before: unknown, after: unknown, at = ''): Record<string, unknown> {
  if (isDeepStrictEqual(before, after)) return {};
  if (!isObject(before) || !isObject(after)) return { [at]: after };
  return Object.assign(
    {},
    ...[...new Set([...Object.keys(before), ...Object.keys(after)])].map((key) => {
      const place = at ? `${at}.${key}` : key;
      return key in after ? difference(before[key], after[key], place) : { [place]: '(left out)' };
    }),
  ) as Record<string, unknown>;
}

function whatIsGot(event: TrackerEvent, got: TrackerEvent | undefined): Gets {
  if (!got) return 'nothing';
  if (isDeepStrictEqual(got, event)) return 'all';
  const changed = difference(event, got);
  // So little is left of a tombstone that it's shorter to say what.
  const left = { ...difference({ ...event, data: null }, { ...got, data: null }), data: got.data };
  return JSON.stringify(left).length < JSON.stringify(changed).length ? left : changed;
}

/** For each event, who gets what: `{ [event]: { [names of viewers]: what they get } }`. */
export type Shown = Record<string, Record<string, Gets>>;

/** `shown` has what each viewer was given, out of `all`. */
export function whoGetsWhat(all: TrackerEvent[], shown: Record<string, TrackerEvent[]>): Shown {
  const names = Object.keys(EVENTS);
  return Object.fromEntries(
    all.map((event) => {
      const groups = new Map<string, { gets: Gets; viewers: string[] }>();
      for (const [viewer, events] of Object.entries(shown)) {
        const found = events.filter((e) => e.id === event.id);
        if (found.length > 1) throw new Error(`${viewer} got ${event.id} twice`);
        const gets = whatIsGot(event, found[0]);
        const key = JSON.stringify(gets);
        const group = groups.get(key) ?? { gets, viewers: [] };
        group.viewers.push(viewer);
        groups.set(key, group);
      }
      return [
        names[Number(event.id.slice('evt_'.length))]!,
        Object.fromEntries([...groups.values()].map((g) => [g.viewers.join(' '), g.gets])),
      ];
    }),
  );
}
