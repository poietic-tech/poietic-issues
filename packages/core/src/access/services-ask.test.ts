import type { Question } from '@poietic-tech/access';
import { testDialect } from '@poietic-tech/issues-db/testing';
import type { IssuesAction } from '@poietic-tech/issues-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ANONYMOUS_ACTOR,
  createContext,
  type ServiceContext,
  SYSTEM_ACTOR,
  withActor,
} from '../context.ts';
import type { DomainError } from '../errors.ts';
import { deleteAttachment, uploadAttachment } from '../services/attachments.ts';
import { createComment, listComments, updateComment } from '../services/comments.ts';
import { bulkUpdateIssues, deleteIssue, updateIssue } from '../services/issues.ts';
import { createLink, listIssueLinks } from '../services/links.ts';
import { createProject, getProject, listProjects, updateProject } from '../services/projects.ts';
import { getMe, listUsers, updateUser } from '../services/users.ts';
import { deleteView, getView, listViews } from '../services/views.ts';
import { countQueries, createTestContext, type TestContext } from '../testing.ts';
import { createRoles, noBlobs, type Roles, type WriteWorld } from './write-operations.ts';

describe(`every service asks for an action (${testDialect()})`, () => {
  let t: TestContext;
  let w: WriteWorld;
  let people: Roles['people'];
  let world: Roles['world'];
  let anonymous: ServiceContext;
  beforeAll(async () => {
    t = await createTestContext();
    ({ people, world } = await createRoles(t, 'NL'));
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
    const { db, queries } = countQueries(people.editor.db);
    const editor = createContext(db, people.editor.actor);
    const cost = async <T>(run: () => Promise<T>) => {
      const before = queries();
      const value = await run();
      return { value, cost: queries() - before };
    };
    const one = await cost(() => getProject(editor, w.key));
    const some = await cost(() => listProjects(editor));
    await world(people.editor);
    const more = await cost(() => listProjects(editor));
    expect(more.value.length).toBeGreaterThan(some.value.length);
    expect(more.cost).toBe(some.cost);
    // The project, its repositories, its visibility, and the caller's membership, which finding the project reads too.
    expect(one.cost).toBe(6);
    expect(some.cost).toBeLessThanOrEqual(one.cost);
    for (const p of more.value) expect(p).toEqual(await getProject(people.editor, p.id));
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
