import type { Question } from '@poietic-tech/access';
import { testDialect } from '@poietic-tech/issues-db/testing';
import type { IssuesAction } from '@poietic-tech/issues-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANONYMOUS_ACTOR, type ServiceContext, withActor } from '../context.ts';
import type { DomainError } from '../errors.ts';
import { deleteAttachment } from '../services/attachments.ts';
import { createComment, deleteComment } from '../services/comments.ts';
import { createIssue, deleteIssue, updateIssue } from '../services/issues.ts';
import { createProject, getProject, updateProject } from '../services/projects.ts';
import { createUser, createUserUnchecked, listUsers, toActor } from '../services/users.ts';
import { createView, deleteView, listViews, updateView } from '../services/views.ts';
import { listWebhooks } from '../services/webhooks.ts';
import type { BlobStore } from '../storage/blob-store.ts';
import { createTestContext, grant, type TestContext } from '../testing.ts';
import { requireAction } from './permissions.ts';

/** `requireAction` refuses with the same error as the service that does its own check today. */
describe(`requireAction (${testDialect()})`, () => {
  let t: TestContext;
  let callers: Record<'viewer' | 'editor' | 'outsider' | 'anonymous', ServiceContext>;
  const blobs = {} as BlobStore; // never reached: every call here is refused

  beforeAll(async () => {
    t = await createTestContext();
    const person = async (handle: string) =>
      withActor(t.ctx, toActor(await createUserUnchecked(t.ctx, { handle, name: handle })));
    callers = {
      viewer: await person('viewer'),
      editor: await person('editor'),
      outsider: await person('outsider'),
      anonymous: withActor(t.ctx, ANONYMOUS_ACTOR),
    };
  });
  afterAll(() => t.destroy());

  async function world(visibility: 'public' | 'private') {
    const key = visibility === 'public' ? 'PUB' : 'PRIV';
    const project = await createProject(t.ctx, { key, name: key, visibility });
    await grant(t, key, callers.viewer, 'viewer');
    await grant(t, key, callers.editor, 'editor');
    const issue = await createIssue(t.ctx, key, { title: 'one' });
    const comment = await createComment(t.ctx, issue.key, { body: 'by the admin' });
    const view = (await listViews(t.ctx, key)).find((v) => v.ownerId === null)!;
    const attachment = t.ctx.ids('attachment');
    await t.db.kysely
      .insertInto('attachments')
      .values({
        id: attachment,
        issue_id: issue.id,
        comment_id: null,
        uploader_id: t.admin.id,
        filename: 'a.txt',
        content_type: 'text/plain',
        size: 1,
        sha256: 'x',
        storage_key: attachment,
        created_at: t.ctx.clock.now().toISOString(),
        deleted_at: null,
      })
      .execute();
    return { in: project.id, key, issue, comment, view, attachment };
  }
  type World = Awaited<ReturnType<typeof world>>;

  interface Row {
    action: IssuesAction;
    question?: (w: World) => Question;
    what: (w: World) => { kind: string; ref: string };
    today: (ctx: ServiceContext, w: World) => Promise<unknown>;
  }
  const aProject = (w: World) => ({ kind: 'Project', ref: w.key });
  const anIssue = (w: World) => ({ kind: 'Issue', ref: w.issue.key });
  const here = (w: World) => ({ in: w.in });
  const live = (w: World) => ({ in: w.in, deleted: false });
  const rows: Row[] = [
    { action: 'app.see_people', what: aProject, today: (ctx) => listUsers(ctx) },
    {
      action: 'app.create_project',
      what: aProject,
      today: (ctx) => createProject(ctx, { key: 'NEW', name: 'New' }),
    },
    {
      action: 'app.manage_users',
      what: aProject,
      today: (ctx) => createUser(ctx, { handle: 'new', name: 'New' }),
    },
    { action: 'app.manage_webhooks', what: aProject, today: (ctx) => listWebhooks(ctx) },
    {
      action: 'project.view',
      question: here,
      what: aProject,
      today: (ctx, w) => getProject(ctx, w.key),
    },
    {
      action: 'project.edit',
      question: here,
      what: aProject,
      today: (ctx, w) => createIssue(ctx, w.key, { title: 'two' }),
    },
    {
      action: 'project.configure',
      question: here,
      what: aProject,
      today: (ctx, w) => updateProject(ctx, w.key, { name: w.key }),
    },
    {
      action: 'project.archive',
      question: here,
      what: aProject,
      today: (ctx, w) => updateProject(ctx, w.key, { archived: false }),
    },
    {
      action: 'project.save_view',
      question: here,
      what: aProject,
      today: (ctx, w) => createView(ctx, w.key, { name: 'mine', layout: 'list', shared: false }),
    },
    {
      action: 'issue.edit',
      question: live,
      what: anIssue,
      today: (ctx, w) => updateIssue(ctx, w.issue.key, { title: w.issue.title }),
    },
    {
      action: 'issue.purge',
      question: live,
      what: anIssue,
      today: (ctx, w) => deleteIssue(ctx, w.issue.key, { permanent: true }),
    },
    {
      action: 'comment.edit',
      question: (w) => ({ in: w.in, author: t.admin.id, removed: false, 'issue.deleted': false }),
      what: (w) => ({ kind: 'Comment', ref: w.comment.id }),
      today: (ctx, w) => deleteComment(ctx, w.comment.id),
    },
    {
      action: 'attachment.delete',
      question: (w) => ({
        in: w.in,
        uploader: t.admin.id,
        on_removed_comment: false,
        'issue.deleted': false,
      }),
      what: (w) => ({ kind: 'Attachment', ref: w.attachment }),
      today: (ctx, w) => deleteAttachment(ctx, blobs, w.attachment),
    },
    {
      action: 'saved_view.edit',
      question: (w) => ({ in: w.in, owner: null, shared: true }),
      what: (w) => ({ kind: 'View', ref: w.view.id }),
      today: (ctx, w) => updateView(ctx, w.view.id, { name: w.view.name }),
    },
  ];

  const outcome = (run: Promise<unknown>) =>
    run.then(
      () => 'ok',
      (e: DomainError) => `${e.code}: ${e.message}`,
    );

  it.each(['public', 'private'] as const)(
    'refuses as the services do, in a %s project',
    async (visibility) => {
      const w = await world(visibility);
      for (const { action, question, what, today } of rows)
        for (const [name, ctx] of Object.entries(callers)) {
          const now = await outcome(requireAction(ctx, action, question?.(w), what(w)));
          expect(now, `${name}: ${action}`).toBe(await outcome(today(ctx, w)));
        }
    },
  );

  it('says why the last shared view stays', async () => {
    const { id } = await createProject(t.ctx, { key: 'LAST', name: 'Last' });
    const manager = withActor(
      t.ctx,
      toActor(await createUserUnchecked(t.ctx, { handle: 'manager', name: 'Manager' })),
    );
    await grant(t, 'LAST', manager, 'manager');
    const shared = (await listViews(t.ctx, 'LAST')).filter((v) => v.ownerId === null);
    for (const v of shared.slice(1)) await deleteView(manager, v.id);
    const last = shared[0]!.id;
    expect(
      await outcome(
        requireAction(
          manager,
          'saved_view.delete_last_shared',
          { in: id, owner: null, shared: true },
          { kind: 'View', ref: last },
        ),
      ),
    ).toBe(await outcome(deleteView(manager, last)));
  });
});
