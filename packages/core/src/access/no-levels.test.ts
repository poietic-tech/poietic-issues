import { readdirSync, readFileSync } from 'node:fs';
import type { Question } from '@poietic-tech/access';
import { withWriteTx } from '@poietic-tech/issues-db';
import { testDialect } from '@poietic-tech/issues-db/testing';
import type { IssuesAction } from '@poietic-tech/issues-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OPERATIONS } from '../access-matrix.operations.ts';
import { ANONYMOUS_ACTOR, type ServiceContext, SYSTEM_ACTOR, withActor } from '../context.ts';
import { DomainError } from '../errors.ts';
import { deleteAttachment, uploadAttachment } from '../services/attachments.ts';
import { createComment, listComments, updateComment } from '../services/comments.ts';
import { bulkUpdateIssues, deleteIssue, updateIssue } from '../services/issues.ts';
import { createLink, listIssueLinks } from '../services/links.ts';
import { createProject, getProject, listProjects, updateProject } from '../services/projects.ts';
import { createUser, getMe, listUsers, toActor, updateUser } from '../services/users.ts';
import { deleteView, getView, listViews } from '../services/views.ts';
import { createTestContext, grant, type TestContext } from '../testing.ts';
import type { Permissions } from './permissions.ts';
import { createWriteWorld, noBlobs, WRITES, type WriteWorld } from './write-operations.ts';

const here = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, here), 'utf8');
const services = readdirSync(new URL('services/', here))
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => `services/${f}`);

describe('the sources of the services', () => {
  const LEVELS =
    /projectLevel|requireLevel|readableProjectIds|writableProjectIds|whereReadable|requireAdmin|isAdmin\(|atLeast/;

  it('only own.ts uses the levels and roles of today', () => {
    // services/events.ts is converted next, with the other lists and the stream.
    const converted = ['refs.ts', ...services].filter((f) => f !== 'services/events.ts');
    expect(converted.filter((f) => LEVELS.test(read(f)))).toEqual([]);
  });

  it('every function that writes is among the operations below', () => {
    /** The tracker's own work, which nobody asks for, and a person's own session. */
    const unasked = [
      'applyDirectory',
      'createSession',
      'createUserUnchecked',
      'deleteSession',
      'deliverDueWebhooks',
      'dispatchWebhookEvents',
      'ensureBuiltins',
      'signInWithSso',
    ];
    const operations = read('access-matrix.operations.ts') + read('access/write-operations.ts');
    const writers = services.flatMap((f) =>
      read(f)
        .split(/^export async function /m)
        .slice(1)
        .filter((text) =>
          /\b(guardedWrite|writeTo|patchIssues|withWriteTx)\(/.test(text.split(/^}/m)[0]!),
        )
        .map((text) => /^\w+/.exec(text)![0]),
    );
    expect(writers.length).toBeGreaterThan(40);
    expect(
      writers.filter((name) => !new RegExp(`\\b${name}\\(ctx\\b`).test(operations)).sort(),
    ).toEqual(unasked);
  });
});

describe(`every service asks for an action (${testDialect()})`, () => {
  let t: TestContext;
  let w: WriteWorld;
  let people: Record<'manager' | 'editor' | 'viewer' | 'outsider', ServiceContext>;
  let anonymous: ServiceContext;
  let worlds = 0;

  /** A new world in which each of `people` has the role that they're named after. */
  async function world(caller: ServiceContext, visibility: 'public' | 'private' = 'private') {
    const made = await createWriteWorld(t, `NL${worlds++}`, caller, visibility);
    for (const role of ['manager', 'editor', 'viewer'] as const)
      await grant(t, made.key, people[role], role);
    return made;
  }

  beforeAll(async () => {
    t = await createTestContext();
    const person = async (handle: string) =>
      withActor(t.ctx, toActor(await createUser(t.ctx, { handle, name: handle })));
    people = {
      manager: await person('manager'),
      editor: await person('editor'),
      viewer: await person('viewer'),
      outsider: await person('outsider'),
    };
    await person('newcomer'); // for the access matrix's "add member"
    anonymous = withActor(t.ctx, ANONYMOUS_ACTOR);
    w = await world(people.editor);
  });
  afterAll(() => t.destroy());

  type Asked = [IssuesAction, Question?];
  /** What a caller's permissions were asked, until the first refusal. */
  async function asked(ctx: ServiceContext, run: (ctx: ServiceContext) => Promise<unknown>) {
    const questions: Asked[] = [];
    const { permissions } = ctx;
    const noted =
      (method: 'check' | 'can' | 'hint') =>
      async (action: IssuesAction, q?: Question): Promise<never> => {
        questions.push(q ? [action, q] : [action]);
        return permissions[method](action, q) as Promise<never>;
      };
    const error = await run({
      ...ctx,
      permissions: {
        ...permissions,
        check: noted('check'),
        can: noted('can'),
        hint: noted('hint'),
      },
    }).then(
      () => undefined,
      (e: unknown) => e as DomainError,
    );
    return { questions, error };
  }

  describe('inside a write transaction', () => {
    /** The caller, whose permissions note every question that is asked while a write transaction is open. */
    function watched(ctx: ServiceContext) {
      let open = 0;
      const inside: string[] = [];
      const during =
        <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
        async (...args: A): Promise<R> => {
          open++;
          try {
            return await run(...args);
          } finally {
            open--;
          }
        };
      const { kysely } = ctx.db;
      // What `withWriteTx` opens: a connection on SQLite, a transaction on Postgres.
      const opener = (target: { execute: (run: never) => Promise<unknown> }) => ({
        execute: (run: (tx: never) => Promise<unknown>) =>
          target.execute(during(run) as unknown as never),
      });
      const db = new Proxy(ctx.db, {
        get: (target, name) =>
          name !== 'kysely'
            ? Reflect.get(target, name, target)
            : new Proxy(kysely, {
                get(k, method) {
                  if (method === 'connection') return () => opener(k.connection());
                  if (method === 'transaction') return () => opener(k.transaction());
                  const value: unknown = Reflect.get(k, method, k);
                  return typeof value === 'function' ? value.bind(k) : value;
                },
              }),
      });
      const asks = (name: string) => {
        if (open === 0) return;
        inside.push(name);
        throw new Error(`Asked ${name} inside a write transaction`);
      };
      const { permissions } = ctx;
      const guarded: Permissions = {
        check: async (action, q) => (asks(`check ${action}`), permissions.check(action, q)),
        can: async (action, q) => (asks(`can ${action}`), permissions.can(action, q)),
        hint: async (action, q) => (asks(`hint ${action}`), permissions.hint(action, q)),
        hints: async (action, ids) => (asks(`hints ${action}`), permissions.hints(action, ids)),
        filter: async (action) => (asks(`filter ${action}`), permissions.filter(action)),
        goodUntil: async () => (asks('goodUntil'), permissions.goodUntil()),
      };
      return { ctx: { ...ctx, db, permissions: guarded }, inside };
    }

    it.each([...OPERATIONS, ...WRITES].map((op) => [op.name, op] as const))(
      'nothing is asked: %s',
      async (_, op) => {
        // An admin may do all of it. The others take the ways that an admin doesn't, and may be refused.
        for (const caller of [t.ctx, people.manager, people.editor]) {
          const { ctx, inside } = watched(caller);
          const refused = await op.run(ctx, await world(caller)).then(
            () => null,
            (e: unknown) => e,
          );
          expect(inside).toEqual([]);
          if (caller === t.ctx) expect(refused).toBeNull();
          else if (refused !== null) expect(refused).toBeInstanceOf(DomainError);
        }
      },
    );

    it('a question there would be noticed', async () => {
      const { ctx, inside } = watched(t.ctx);
      const ask = () => ctx.permissions.can('app.see_people');
      expect(await ask()).toBe(true);
      await expect(withWriteTx(ctx.db, ask)).rejects.toThrow('inside a write transaction');
      expect(inside).toEqual(['can app.see_people']);
    });
  });

  it('asks issue.view before project.comment', async () => {
    const trashed = { in: w.projectId, deleted: true };
    const comment = (ctx: ServiceContext) => createComment(ctx, w.trashed, { body: 'x' });
    expect(await asked(people.viewer, comment)).toMatchObject({
      questions: [['issue.view', trashed]],
      error: { code: 'NOT_FOUND' },
    });
    expect(await asked(people.editor, comment)).toMatchObject({
      questions: [
        ['issue.view', trashed],
        ['project.comment', { in: w.projectId }],
      ],
      error: { code: 'CONFLICT' },
    });
  });

  it('a removed comment is not found, for a manager too', async () => {
    for (const who of [t.ctx, people.manager, people.editor, people.viewer, anonymous])
      await expect(updateComment(who, w.removedCommentId, { body: 'x' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
  });

  it('asks about what is missing as well, as something live, and never with an empty `in`', async () => {
    const missing = async (run: (ctx: ServiceContext) => Promise<unknown>) => {
      const { questions, error } = await asked(people.editor, run);
      return [...questions, error?.code];
    };
    expect(await missing((ctx) => updateIssue(ctx, 'NO-1', { title: 'x' }))).toEqual([
      ['issue.edit', { in: 'NO-1', deleted: false }],
      'NOT_FOUND',
    ]);
    expect(await missing((ctx) => updateProject(ctx, 'NO', { archived: true }))).toEqual([
      ['project.archive', { in: 'NO' }],
      'FORBIDDEN',
    ]);
    const target = '';
    const { questions, error } = await asked(people.editor, (ctx) =>
      createLink(ctx, w.issue, { type: 'relates', target }),
    );
    expect(questions.at(-1)).toEqual(['issue.view', { in: 'prj_none', deleted: false }]);
    expect(error).toMatchObject({ code: 'NOT_FOUND', message: 'Issue "" not found' });
  });

  it("something else's ref never answers for a project", async () => {
    const project = await createProject(t.ctx, { key: 'OPN', name: 'Open', visibility: 'public' });
    for (const who of [people.outsider, anonymous])
      await expect(updateIssue(who, project.id, { title: 'x' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
  });

  it('each right that a change to a project touches is asked for', async () => {
    const patch = { name: 'n', visibility: 'private', defaultType: 'Bug' } as const;
    const { questions } = await asked(people.manager, (ctx) => updateProject(ctx, w.key, patch));
    expect(questions.slice(0, 3).map(([action]) => action)).toEqual([
      'project.configure',
      'project.share',
      'project.edit',
    ]);
  });

  it('a refusal about one of several issues comes where it always did', async () => {
    const bulk = (status?: string) =>
      bulkUpdateIssues(people.editor, [w.issue, w.foreign], { priority: 2, status });
    await expect(bulk('nope')).rejects.toMatchObject({ message: 'Status "nope" not found' });
    await expect(bulk()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const parent = (status: string) =>
      updateIssue(people.editor, w.issue, { status, parent: 'NO-1' });
    await expect(parent('nope')).rejects.toMatchObject({ message: 'Status "nope" not found' });
    await expect(parent('Todo')).rejects.toMatchObject({ message: 'Issue "NO-1" not found' });
  });

  it('decides again about an issue that was trashed while its file was stored', async () => {
    const made = await world(people.editor);
    const stored: string[] = [];
    const blobs = {
      ...noBlobs,
      async put(key: string) {
        stored.push(key);
        await deleteIssue(t.ctx, made.issue);
      },
      async delete(key: string) {
        stored.splice(stored.indexOf(key), 1);
      },
    };
    const data = new TextEncoder().encode('hi');
    await expect(
      uploadAttachment(people.editor, blobs, made.issue, { filename: 'a', data }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(stored).toEqual([]);
  });

  it("the uploader and managers delete an attachment, and it isn't found twice", async () => {
    const made = await world(people.editor);
    await deleteAttachment(people.editor, noBlobs, made.ownAttachmentId);
    await expect(
      deleteAttachment(people.editor, noBlobs, made.ownAttachmentId),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(deleteAttachment(people.editor, noBlobs, made.attachmentId)).rejects.toThrow(
      'You can only delete your own attachments',
    );
    await deleteAttachment(people.manager, noBlobs, made.attachmentId);
  });

  it('asks about the last shared view only when it is the last', async () => {
    const made = await world(people.manager);
    const [first, last] = made.sharedViewIds;
    const shared = { in: made.projectId, owner: null, shared: true };
    const remove = (id: string) => asked(people.manager, (ctx) => deleteView(ctx, id));
    expect(await remove(first!)).toEqual({ questions: [['saved_view.edit', shared]] });
    expect(await remove(last!)).toMatchObject({
      questions: [
        ['saved_view.edit', shared],
        ['saved_view.delete_last_shared', shared],
      ],
      error: { message: 'Cannot delete the last shared view of a project' },
    });
  });

  it("a personal view is its owner's alone, for the tracker's own actor too", async () => {
    const system = withActor(t.ctx, SYSTEM_ACTOR);
    for (const who of [system, t.ctx, people.manager]) {
      expect((await listViews(who, w.key)).map((v) => v.id)).toEqual(w.sharedViewIds);
      await expect(getView(who, w.ownViewId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(deleteView(who, w.ownViewId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect((await getView(people.editor, w.ownViewId)).id).toBe(w.ownViewId);
  });

  it('lists show what a check allows', async () => {
    const comments = async (who: ServiceContext) =>
      (await listComments(who, w.issue, { includeDeleted: true })).map((c) => c.id);
    expect(await comments(people.editor)).toContain(w.removedCommentId);
    expect(await comments(people.viewer)).not.toContain(w.removedCommentId);
    const links = async (who: ServiceContext) =>
      (await listIssueLinks(who, w.issue)).map((l) => l.id);
    expect(await links(people.editor)).toEqual([w.linkId, w.foreignLinkId]);
  });

  it('updateUser refuses as it always did', async () => {
    const own = 'You can only edit your own profile';
    const other = w.personId;
    for (const [who, ref, patch] of [
      [anonymous, other, { name: 'x' }],
      [anonymous, other, { role: 'admin' }],
      [people.editor, other, { name: 'x' }],
      [people.editor, other, {}],
      [people.editor, 'me', { handle: 'x1' }],
      [people.editor, 'me', { role: 'admin' }],
      [people.editor, 'me', { name: 'x', deactivated: true }],
      [people.editor, w.ownAgentId, { inheritsOwnerAccess: true, name: 'x' }],
    ] as const)
      await expect(updateUser(who, ref, patch)).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: own,
      });
    await expect(updateUser(anonymous, 'nobody', { name: 'x' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('only admins and the person themselves see an email', async () => {
    const emails = async (who: ServiceContext) =>
      (await listUsers(who)).filter((u) => u.email !== null).map((u) => u.id);
    expect(await emails(t.ctx)).toContain(w.personId);
    expect(await emails(people.editor)).toEqual([]);
  });

  it('says what the caller can do in a project', async () => {
    const can = async (who: ServiceContext) => (await getProject(who, w.key)).can.sort();
    const view = ['project.save_view', 'project.view'];
    const edit = ['project.comment', 'project.edit', ...view];
    const manage = [
      'project.comment',
      'project.configure',
      'project.edit',
      'project.moderate',
      'project.save_view',
      'project.share',
      'project.view',
    ];
    expect(await can(people.editor)).toEqual(edit);
    expect(await can(people.viewer)).toEqual(view);
    expect(await can(people.manager)).toEqual(manage);
    expect(await can(t.ctx)).toEqual([...manage, 'project.archive'].sort());
    const open = await world(t.ctx, 'public');
    expect((await getProject(anonymous, open.key)).can).toEqual(['project.view']);
  });

  it('asks as little for many projects as for one', async () => {
    const queries = async () => {
      let hints = 0;
      const { permissions } = people.editor;
      const ctx: ServiceContext = {
        ...people.editor,
        permissions: {
          ...permissions,
          hints: (action, ids) => (hints++, permissions.hints(action, ids)),
          hint: () => Promise.reject(new Error('one by one')),
          check: () => Promise.reject(new Error('one by one')),
        },
      };
      const projects = await listProjects(ctx);
      return { hints, projects };
    };
    const before = await queries();
    await world(people.editor);
    const after = await queries();
    expect(after.projects.length).toBeGreaterThan(before.projects.length);
    expect(after.hints).toBe(before.hints);
    for (const p of after.projects) expect(p).toEqual(await getProject(people.editor, p.id));
  });

  it('/me says what the caller can do in the app', async () => {
    const canOf = async (who: ServiceContext) => {
      const me = await getMe(who);
      return 'can' in me ? [...me.can].sort() : me;
    };
    expect(await canOf(t.ctx)).toEqual([
      'app.create_project',
      'app.manage_users',
      'app.manage_webhooks',
      'app.see_people',
    ]);
    expect(await canOf(t.member)).toEqual(['app.see_people']);
    expect(await canOf(anonymous)).toEqual({ anonymous: true });
  });
});
