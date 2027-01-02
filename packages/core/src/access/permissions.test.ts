import type { Question } from '@poietic-tech/access';
import { testDialect } from '@poietic-tech/issues-db/testing';
import type { IssuesAction } from '@poietic-tech/issues-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANONYMOUS_ACTOR, type ServiceContext, withActor } from '../context.ts';
import type { DomainError } from '../errors.ts';
import { deleteAttachment, getAttachment } from '../services/attachments.ts';
import { createComment, deleteComment } from '../services/comments.ts';
import { createIssue, deleteIssue, getIssue, updateIssue } from '../services/issues.ts';
import { addMember } from '../services/members.ts';
import { createProject, getProject, updateProject } from '../services/projects.ts';
import { createUser, getUser, listUsers, toActor, updateUser } from '../services/users.ts';
import { createView, deleteView, getView, updateView } from '../services/views.ts';
import {
  createWebhook,
  deleteWebhook,
  getWebhook,
  getWebhookDelivery,
  listWebhookDeliveries,
  listWebhooks,
  redeliverWebhook,
  rotateWebhookSecret,
  testWebhook,
  updateWebhook,
} from '../services/webhooks.ts';
import { createTestContext, type TestContext } from '../testing.ts';
import { requireAction } from './permissions.ts';
import {
  createRoles,
  noBlobs,
  type Roles,
  webhookPolicy,
  type WriteWorld,
} from './write-operations.ts';

/**
 * Every refusal, written out as `code: message`. The texts are those of the code at dcc4b99, before services asked for
 * actions. They are never taken from what `requireAction` answers now: the services call it themselves, so to compare it
 * with them would show nothing.
 */
const CALLERS = ['anonymous', 'viewer', 'editor', 'outsider'] as const;
/** What each of `CALLERS` gets, in that order. `{ref}` is the ref that the caller gave. */
type Column = readonly [string, string, string, string];

const OK = 'ok';
const SIGN_IN = 'UNAUTHENTICATED: Sign in to make changes';
const READ_ONLY = 'FORBIDDEN: You have read-only access to this project';
const MANAGERS = 'FORBIDDEN: Only project managers can do this';
const NO_PROJECT = 'NOT_FOUND: Project "{ref}" not found';
const NO_ISSUE = 'NOT_FOUND: Issue "{ref}" not found';
const NO_COMMENT = 'NOT_FOUND: Comment "{ref}" not found';
const NO_ATTACHMENT = 'NOT_FOUND: Attachment "{ref}" not found';
const NO_VIEW = 'NOT_FOUND: View "{ref}" not found';

const ALL: Column = [OK, OK, OK, OK];
const SEE_PEOPLE: Column = ['UNAUTHENTICATED: Sign in to see users', OK, OK, OK];
const adminsOnly = (signedOut: string, others: string): Column => [
  signedOut,
  others,
  others,
  others,
];
const CREATE_PROJECTS = adminsOnly(
  'UNAUTHENTICATED: Sign in to create projects',
  'FORBIDDEN: Only admins can create projects',
);
const CREATE_USERS = adminsOnly(
  'UNAUTHENTICATED: Sign in to create users',
  'FORBIDDEN: Only admins can create users',
);
const WEBHOOKS = adminsOnly(
  'UNAUTHENTICATED: Sign in to manage webhooks',
  'FORBIDDEN: Only admins can manage webhooks',
);
const ARCHIVE = adminsOnly(
  'UNAUTHENTICATED: Sign in to archive projects',
  'FORBIDDEN: Only admins can archive projects',
);
const PURGE = adminsOnly(
  'UNAUTHENTICATED: Sign in to permanently delete issues',
  'FORBIDDEN: Only admins can permanently delete issues',
);

interface Row {
  action: IssuesAction;
  question?: (w: WriteWorld) => Question;
  what: (w: WriteWorld) => { kind: string; ref: string };
  /** A service that refuses for this action. Without one, only buttons go by it. */
  service?: (ctx: ServiceContext, w: WriteWorld) => Promise<unknown>;
  public: Column;
  private: Column;
}
const app = () => ({ kind: 'App', ref: 'issues' });
const aProject = (w: WriteWorld) => ({ kind: 'Project', ref: w.key });
const anIssue = (w: WriteWorld) => ({ kind: 'Issue', ref: w.issue });
const aComment = (w: WriteWorld) => ({ kind: 'Comment', ref: w.commentId });
const anAttachment = (w: WriteWorld) => ({ kind: 'Attachment', ref: w.attachmentId });
const aView = (w: WriteWorld) => ({ kind: 'View', ref: w.sharedViewIds[0]! });
const here = (w: WriteWorld) => ({ in: w.projectId });
const live = (w: WriteWorld) => ({ in: w.projectId, deleted: false });
// Somebody else's, whoever asks.
const comment = (w: WriteWorld) => ({
  in: w.projectId,
  author: 'usr_other',
  removed: false,
  'issue.deleted': false,
});
const attachment = (w: WriteWorld) => ({
  in: w.projectId,
  uploader: 'usr_other',
  on_removed_comment: false,
  'issue.deleted': false,
});
const shared = (w: WriteWorld) => ({ in: w.projectId, owner: null, shared: true });

const ROWS: Row[] = [
  {
    action: 'app.see_people',
    what: app,
    service: (ctx) => listUsers(ctx),
    public: SEE_PEOPLE,
    private: SEE_PEOPLE,
  },
  {
    action: 'app.create_project',
    what: app,
    service: (ctx) => createProject(ctx, { key: 'NEW', name: 'New' }),
    public: CREATE_PROJECTS,
    private: CREATE_PROJECTS,
  },
  {
    action: 'app.manage_users',
    what: app,
    service: (ctx) => createUser(ctx, { handle: 'new', name: 'New' }),
    public: CREATE_USERS,
    private: CREATE_USERS,
  },
  {
    action: 'app.manage_webhooks',
    what: app,
    service: (ctx) => listWebhooks(ctx),
    public: WEBHOOKS,
    private: WEBHOOKS,
  },
  {
    action: 'project.view',
    question: here,
    what: aProject,
    service: (ctx, w) => getProject(ctx, w.key),
    public: ALL,
    private: [NO_PROJECT, OK, OK, NO_PROJECT],
  },
  {
    action: 'project.comment',
    question: here,
    what: anIssue,
    service: (ctx, w) => createComment(ctx, w.issue, { body: 'hello' }),
    public: [SIGN_IN, READ_ONLY, OK, READ_ONLY],
    private: [NO_ISSUE, READ_ONLY, OK, NO_ISSUE],
  },
  {
    action: 'project.edit',
    question: here,
    what: aProject,
    service: (ctx, w) => createIssue(ctx, w.key, { title: 'new' }),
    public: [SIGN_IN, READ_ONLY, OK, READ_ONLY],
    private: [NO_PROJECT, READ_ONLY, OK, NO_PROJECT],
  },
  {
    action: 'project.moderate',
    question: here,
    what: aProject,
    public: [SIGN_IN, MANAGERS, MANAGERS, MANAGERS],
    private: [NO_PROJECT, MANAGERS, MANAGERS, NO_PROJECT],
  },
  {
    action: 'project.configure',
    question: here,
    what: aProject,
    service: (ctx, w) => updateProject(ctx, w.key, { name: 'new' }),
    public: [SIGN_IN, MANAGERS, MANAGERS, MANAGERS],
    private: [NO_PROJECT, MANAGERS, MANAGERS, NO_PROJECT],
  },
  {
    action: 'project.share',
    question: here,
    what: aProject,
    service: (ctx, w) => addMember(ctx, w.key, { user: '@newcomer', role: 'viewer' }),
    public: [SIGN_IN, MANAGERS, MANAGERS, MANAGERS],
    private: [NO_PROJECT, MANAGERS, MANAGERS, NO_PROJECT],
  },
  {
    // Before the project is looked up, so a private one isn't "not found".
    action: 'project.archive',
    question: here,
    what: aProject,
    service: (ctx, w) => updateProject(ctx, w.key, { archived: true }),
    public: ARCHIVE,
    private: ARCHIVE,
  },
  {
    action: 'project.save_view',
    question: here,
    what: aProject,
    service: (ctx, w) => createView(ctx, w.key, { name: 'mine', layout: 'list', shared: false }),
    public: [SIGN_IN, OK, OK, OK],
    private: [NO_PROJECT, OK, OK, NO_PROJECT],
  },
  {
    action: 'issue.view',
    question: live,
    what: anIssue,
    service: (ctx, w) => getIssue(ctx, w.issue),
    public: ALL,
    private: [NO_ISSUE, OK, OK, NO_ISSUE],
  },
  {
    action: 'issue.edit',
    question: live,
    what: anIssue,
    service: (ctx, w) => updateIssue(ctx, w.issue, { title: 'new' }),
    public: [SIGN_IN, READ_ONLY, OK, READ_ONLY],
    private: [NO_ISSUE, READ_ONLY, OK, NO_ISSUE],
  },
  {
    // Before the issue is looked up, as for archiving.
    action: 'issue.purge',
    question: live,
    what: anIssue,
    service: (ctx, w) => deleteIssue(ctx, w.issue, { permanent: true }),
    public: PURGE,
    private: PURGE,
  },
  {
    action: 'comment.edit',
    question: comment,
    what: aComment,
    service: (ctx, w) => deleteComment(ctx, w.commentId),
    public: [SIGN_IN, READ_ONLY, 'FORBIDDEN: You can only change your own comments', READ_ONLY],
    private: [
      NO_COMMENT,
      READ_ONLY,
      'FORBIDDEN: You can only change your own comments',
      NO_COMMENT,
    ],
  },
  {
    action: 'attachment.view',
    question: attachment,
    what: anAttachment,
    service: (ctx, w) => getAttachment(ctx, w.attachmentId),
    public: ALL,
    private: [NO_ATTACHMENT, OK, OK, NO_ATTACHMENT],
  },
  {
    action: 'attachment.delete',
    question: attachment,
    what: anAttachment,
    service: (ctx, w) => deleteAttachment(ctx, noBlobs, w.attachmentId),
    public: [SIGN_IN, READ_ONLY, 'FORBIDDEN: You can only delete your own attachments', READ_ONLY],
    private: [
      NO_ATTACHMENT,
      READ_ONLY,
      'FORBIDDEN: You can only delete your own attachments',
      NO_ATTACHMENT,
    ],
  },
  {
    action: 'saved_view.view',
    question: shared,
    what: aView,
    service: (ctx, w) => getView(ctx, w.sharedViewIds[0]!),
    public: ALL,
    private: [NO_VIEW, OK, OK, NO_VIEW],
  },
  {
    action: 'saved_view.edit',
    question: shared,
    what: aView,
    service: (ctx, w) => updateView(ctx, w.sharedViewIds[0]!, { name: 'new' }),
    public: [SIGN_IN, MANAGERS, MANAGERS, MANAGERS],
    private: [NO_VIEW, MANAGERS, MANAGERS, NO_VIEW],
  },
];

describe(`refusals (${testDialect()})`, () => {
  let t: TestContext;
  let world: Roles['world'];
  let people: Roles['people'];
  let callers: Record<(typeof CALLERS)[number], ServiceContext>;

  beforeAll(async () => {
    t = await createTestContext();
    ({ people, world } = await createRoles(t, 'RF'));
    callers = { ...people, anonymous: withActor(t.ctx, ANONYMOUS_ACTOR) };
  });
  afterAll(() => t.destroy());

  const outcome = (run: Promise<unknown>) =>
    run.then(
      () => OK,
      (e: DomainError) => `${e.code}: ${e.message}`,
    );
  /** What each of `CALLERS` gets. */
  async function column(run: (ctx: ServiceContext) => Promise<unknown>) {
    const got: string[] = [];
    for (const name of CALLERS) got.push(await outcome(run(callers[name])));
    return got;
  }

  describe.each(['public', 'private'] as const)('in a %s project', (visibility) => {
    let w: WriteWorld;
    beforeAll(async () => {
      w = await world(people.editor, visibility);
    });
    const expected = ({ what, [visibility]: texts }: Row) =>
      texts.map((text) => text.replace('{ref}', what(w).ref));

    it.each(ROWS)('requireAction: $action', async (row) => {
      const ask = (ctx: ServiceContext) =>
        requireAction(ctx, row.action, row.question?.(w), row.what(w));
      expect(await column(ask)).toEqual(expected(row));
    });

    it.each(ROWS.filter((row) => row.service))('the service: $action', async (row) => {
      expect(await column((ctx) => row.service!(ctx, w))).toEqual(expected(row));
    });
  });

  it('requireAction: what has no service that throws for it', async () => {
    const aPerson = { kind: 'User', ref: 'other' };
    const ask = (action: IssuesAction) => (ctx: ServiceContext) =>
      requireAction(ctx, action, { self: false }, aPerson);
    // `updateUser` refuses by itself, below, and to somebody signed out in the same words.
    const own = 'FORBIDDEN: You can only edit your own profile';
    expect((await column(ask('person.edit'))).slice(1)).toEqual([own, own, own]);
    // An email is left out, and not refused. These are the words for what has none of its own.
    const no = 'FORBIDDEN: You do not have permission to do this';
    expect((await column(ask('person.see_email'))).slice(1)).toEqual([no, no, no]);
  });

  it('requireAction: the last shared view', async () => {
    const w = await world(people.manager);
    const ask = (ctx: ServiceContext) =>
      requireAction(ctx, 'saved_view.delete_last_shared', shared(w), aView(w));
    const text = 'FORBIDDEN: Cannot delete the last shared view of a project';
    expect(await outcome(ask(people.manager))).toBe(text);
    expect(await outcome(ask(t.ctx))).toBe(OK);
  });

  it('the last shared view stays', async () => {
    const [first, last] = (await world(people.manager)).sharedViewIds;
    await deleteView(people.manager, first!);
    expect(await outcome(deleteView(people.manager, last!))).toBe(
      'FORBIDDEN: Cannot delete the last shared view of a project',
    );
    // Whoever can't change shared views hears that first.
    expect(await column((ctx) => deleteView(ctx, last!))).toEqual(
      [NO_VIEW, MANAGERS, MANAGERS, NO_VIEW].map((text) => text.replace('{ref}', last!)),
    );
  });

  it('a manager is no admin', async () => {
    const w = await world(people.manager);
    expect(await outcome(updateProject(people.manager, w.key, { archived: true }))).toBe(
      'FORBIDDEN: Only admins can archive projects',
    );
    expect(await outcome(deleteIssue(people.manager, w.issue, { permanent: true }))).toBe(
      'FORBIDDEN: Only admins can permanently delete issues',
    );
  });

  it('people are seen after signing in', async () => {
    expect(await column((ctx) => getUser(ctx, 'viewer'))).toEqual(SEE_PEOPLE);
  });

  it("everything about webhooks is the admins'", async () => {
    const { webhookId, deliveryId } = await world(people.editor);
    const url = 'https://example.com/new';
    const services: Record<string, (ctx: ServiceContext) => Promise<unknown>> = {
      listWebhooks: (ctx) => listWebhooks(ctx),
      getWebhook: (ctx) => getWebhook(ctx, webhookId),
      createWebhook: (ctx) => createWebhook(ctx, { url }, webhookPolicy),
      updateWebhook: (ctx) => updateWebhook(ctx, webhookId, { url }, webhookPolicy),
      rotateWebhookSecret: (ctx) => rotateWebhookSecret(ctx, webhookId),
      deleteWebhook: (ctx) => deleteWebhook(ctx, webhookId),
      testWebhook: (ctx) => testWebhook(ctx, webhookId, webhookPolicy),
      listWebhookDeliveries: (ctx) => listWebhookDeliveries(ctx, webhookId),
      getWebhookDelivery: (ctx) => getWebhookDelivery(ctx, deliveryId),
      redeliverWebhook: (ctx) => redeliverWebhook(ctx, deliveryId),
    };
    for (const [name, run] of Object.entries(services))
      expect(await column(run), name).toEqual(WEBHOOKS);
  });

  describe('updateUser', () => {
    let w: WriteWorld;
    beforeAll(async () => {
      w = await world(people.editor); // the editor owns `ownAgentId`
      await t.db.kysely
        .insertInto('user_identities')
        .values({
          issuer: 'https://auth.example.test',
          subject: 'linked',
          user_id: w.personId,
          created_at: t.ctx.clock.now().toISOString(),
        })
        .execute();
    });
    const same = (text: string): Column => [text, text, text, text];

    it("the system user and a linked user's handle, whoever asks", async () => {
      const system = 'FORBIDDEN: The system user cannot be renamed';
      const linked =
        "FORBIDDEN: This user's handle comes from https://auth.example.test; rename them there";
      const renamed = { handle: 'renamed' };
      expect(await column((ctx) => updateUser(ctx, 'system', renamed))).toEqual(same(system));
      expect(await column((ctx) => updateUser(ctx, w.personId, renamed))).toEqual(same(linked));
      expect(await outcome(updateUser(t.ctx, 'system', renamed))).toBe(system);
      expect(await outcome(updateUser(t.ctx, w.personId, renamed))).toBe(linked);
    });

    it("somebody else's profile, and what only admins change", async () => {
      const own = same('FORBIDDEN: You can only edit your own profile');
      for (const patch of [{ name: 'x' }, { role: 'admin' }, { deactivated: true }, {}] as const)
        expect(await column((ctx) => updateUser(ctx, w.personId, patch))).toEqual(own);
      for (const patch of [{ handle: 'mine' }, { role: 'admin' }, { deactivated: true }] as const)
        for (const name of ['viewer', 'editor', 'outsider'] as const)
          expect(await outcome(updateUser(people[name], 'me', patch))).toBe(own[0]);
    });

    it("whether an agent inherits its owner's access", async () => {
      const text =
        "FORBIDDEN: Only the agent's owner or an admin can change whether it inherits its owner's access";
      const inherit = (ctx: ServiceContext) =>
        updateUser(ctx, w.ownAgentId, { inheritsOwnerAccess: true });
      const agent = withActor(t.ctx, toActor(await getUser(t.ctx, w.ownAgentId)));
      expect(await outcome(inherit(agent))).toBe(text);
      expect(await column(inherit)).toEqual([text, text, OK, text]);
    });
  });
});
