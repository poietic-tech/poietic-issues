import type { World } from '../access-matrix.operations.ts';
import { type ServiceContext, withActor } from '../context.ts';
import { deleteAttachment, uploadAttachment } from '../services/attachments.ts';
import { createComment, deleteComment, updateComment } from '../services/comments.ts';
import {
  addFieldOption,
  createCustomField,
  updateCustomField,
  updateFieldOption,
} from '../services/custom-fields.ts';
import {
  createIssueType,
  deleteIssueType,
  reorderIssueTypes,
  updateIssueType,
} from '../services/issue-types.ts';
import {
  bulkUpdateIssues,
  createIssue,
  deleteIssue,
  moveIssue,
  restoreIssue,
  updateIssue,
} from '../services/issues.ts';
import { createLabel, deleteLabel, updateLabel } from '../services/labels.ts';
import { createLink, deleteLink } from '../services/links.ts';
import {
  removeGroupGrant,
  removeMember,
  setGroupGrant,
  updateMember,
} from '../services/members.ts';
import { createProject, updateProject } from '../services/projects.ts';
import { addRepo, removeRepo } from '../services/repos.ts';
import { createStatus, deleteStatus, reorderStatuses, updateStatus } from '../services/statuses.ts';
import { createUser, createUserUnchecked, toActor, updateUser } from '../services/users.ts';
import { createView, deleteView, listViews, updateView } from '../services/views.ts';
import {
  createWebhook,
  deleteWebhook,
  redeliverWebhook,
  rotateWebhookSecret,
  updateWebhook,
} from '../services/webhooks.ts';
import type { BlobStore } from '../storage/blob-store.ts';
import { grant, type TestContext } from '../testing.ts';

/** Test helper: one of everything that can be written to, in a project of its own. */
export interface WriteWorld extends World {
  projectId: string;
  /** A public project in which the caller has no role. */
  elsewhere: string;
  issueId: string;
  second: string;
  child: string;
  trashed: string;
  /** Has a trashed parent. */
  orphan: string;
  foreign: string;
  trashedLinkId: string;
  foreignLinkId: string;
  ownCommentId: string;
  removedCommentId: string;
  commentInTrashId: string;
  attachmentId: string;
  ownAttachmentId: string;
  attachmentOnRemovedId: string;
  attachmentInTrashId: string;
  selectId: string;
  optionId: string;
  labelId: string;
  statusIds: string[];
  typeIds: string[];
  sharedViewIds: string[];
  ownViewId: string;
  othersViewId: string;
  repoId: string;
  webhookId: string;
  deliveryId: string;
  /** An agent that the caller owns. */
  ownAgentId: string;
  personId: string;
}

export const noBlobs: BlobStore = {
  kind: 'local',
  put: async () => {},
  get: async () => null,
  delete: async () => {},
};
const file = { filename: 'a.txt', data: new TextEncoder().encode('hi') };
export const webhookPolicy = { allowPrivate: true };

/** `caller` owns what the caller's own things are: a person with a row in the database. */
export async function createWriteWorld(
  t: TestContext,
  key: string,
  caller: ServiceContext,
  visibility: World['visibility'] = 'private',
): Promise<WriteWorld> {
  const admin = t.ctx;
  const db = t.db.kysely;
  const now = admin.clock.now().toISOString();
  const project = await createProject(admin, { key, name: key, visibility });
  const elsewhere = `${key}E`;
  await createProject(admin, { key: elsewhere, name: elsewhere, visibility: 'public' });
  await grant(t, key, t.agent, 'editor');
  await setGroupGrant(admin, key, 'readers', { role: 'viewer' });
  const repo = await addRepo(admin, key, { repo: 'acme/site' });
  const label = await createLabel(admin, key, { name: 'first' });
  const text = await createCustomField(admin, key, { key: 'tier', name: 'Tier', type: 'text' });
  const select = await createCustomField(admin, key, {
    key: 'size',
    name: 'Size',
    type: 'select',
    options: [{ value: 's' }, { value: 'm' }],
  });
  const inRepo = { repo: 'acme/site', labels: ['first'] };
  const issue = await createIssue(admin, key, { title: 'one', type: 'Bug', ...inRepo });
  const second = await createIssue(admin, key, { title: 'two' });
  const child = await createIssue(admin, key, { title: 'child', parent: issue.key });
  const trashed = await createIssue(admin, key, { title: 'trashed', ...inRepo });
  const orphan = await createIssue(admin, key, { title: 'orphan', parent: trashed.key });
  const foreign = await createIssue(admin, elsewhere, { title: 'foreign' });
  const link = (target: string) => createLink(admin, issue.key, { type: 'relates', target });
  const [near, far, toTrash] = [
    await link(second.key),
    await link(foreign.key),
    await link(trashed.key),
  ];

  const comment = (at: string, body: string) => createComment(t.agent, at, { body });
  const byAgent = await comment(issue.key, 'by the agent');
  const own = await comment(issue.key, 'by the caller');
  const removed = await comment(issue.key, 'removed');
  const inTrash = await comment(trashed.key, 'in the trash');
  await db
    .updateTable('comments')
    .set({ author_id: caller.actor.id })
    .where('id', '=', own.id)
    .execute();
  const attach = (at: string, commentId?: string) =>
    uploadAttachment(t.agent, noBlobs, at, { ...file, commentId });
  const attachment = await attach(issue.key);
  const ownAttachment = await attach(issue.key);
  const onRemoved = await attach(issue.key, removed.id);
  const attachedInTrash = await attach(trashed.key);
  await db
    .updateTable('attachments')
    .set({ uploader_id: caller.actor.id })
    .where('id', '=', ownAttachment.id)
    .execute();
  await deleteComment(t.agent, removed.id);
  await deleteIssue(admin, trashed.key);

  const shared = (await listViews(admin, key)).filter((v) => v.ownerId === null);
  const personal = { name: 'mine', layout: 'list' as const, shared: false };
  const ownView = await createView(admin, key, personal);
  await db
    .updateTable('views')
    .set({ owner_id: caller.actor.id })
    .where('id', '=', ownView.id)
    .execute();
  const othersView = await createView(t.agent, key, personal);

  const hook = await createWebhook(admin, { url: 'https://example.com/hook' }, webhookPolicy);
  const deliveryId = admin.ids('webhookDelivery');
  await db
    .insertInto('webhook_deliveries')
    .values({
      id: deliveryId,
      webhook_id: hook.id,
      event_seq: 1,
      status: 'dead',
      attempts: 6,
      next_attempt_at: now,
      locked_until: null,
      last_status_code: 500,
      last_error: 'HTTP 500',
      last_attempt_at: now,
      last_duration_ms: 1,
      last_response: null,
      created_at: now,
      updated_at: now,
      completed_at: now,
    })
    .execute();
  const handle = key.toLowerCase();
  const agent = await createUserUnchecked(admin, {
    handle: `${handle}-bot`,
    name: 'Bot',
    kind: 'agent',
  });
  await db
    .updateTable('users')
    .set({ owner_id: caller.actor.id })
    .where('id', '=', agent.id)
    .execute();
  const person = await createUserUnchecked(admin, {
    handle: `${handle}-person`,
    name: 'Person',
    email: `${handle}@example.com`,
  });

  const idsOf = async (table: 'statuses' | 'issue_types') =>
    (
      await db
        .selectFrom(table)
        .select('id')
        .where('project_id', '=', project.id)
        .orderBy('position')
        .execute()
    ).map((r) => r.id);
  return {
    key,
    visibility,
    issue: issue.key,
    commentId: byAgent.id,
    linkId: near.id,
    fieldId: text.id,
    projectId: project.id,
    elsewhere,
    issueId: issue.id,
    second: second.key,
    child: child.key,
    trashed: trashed.key,
    orphan: orphan.key,
    foreign: foreign.key,
    trashedLinkId: toTrash.id,
    foreignLinkId: far.id,
    ownCommentId: own.id,
    removedCommentId: removed.id,
    commentInTrashId: inTrash.id,
    attachmentId: attachment.id,
    ownAttachmentId: ownAttachment.id,
    attachmentOnRemovedId: onRemoved.id,
    attachmentInTrashId: attachedInTrash.id,
    selectId: select.id,
    optionId: select.options[0]!.id,
    labelId: label.id,
    statusIds: await idsOf('statuses'),
    typeIds: await idsOf('issue_types'),
    sharedViewIds: shared.map((v) => v.id),
    ownViewId: ownView.id,
    othersViewId: othersView.id,
    repoId: repo.id,
    webhookId: hook.id,
    deliveryId,
    ownAgentId: agent.id,
    personId: person.id,
  };
}

/** Test helper: people with one role each, and worlds in which they have it. */
export interface Roles {
  people: Record<'manager' | 'editor' | 'viewer' | 'outsider', ServiceContext>;
  /** A new world in which each of `people` has the role that they're named after. */
  world(caller: ServiceContext, visibility?: World['visibility']): Promise<WriteWorld>;
}

export async function createRoles(t: TestContext, prefix: string): Promise<Roles> {
  const person = async (handle: string) =>
    withActor(t.ctx, toActor(await createUser(t.ctx, { handle, name: handle })));
  const people = {
    manager: await person('manager'),
    editor: await person('editor'),
    viewer: await person('viewer'),
    outsider: await person('outsider'),
  };
  await person('newcomer'); // for the access matrix's "add member"
  let worlds = 0;
  return {
    people,
    async world(caller, visibility = 'private') {
      const made = await createWriteWorld(t, `${prefix}${worlds++}`, caller, visibility);
      for (const role of ['manager', 'editor', 'viewer'] as const)
        await grant(t, made.key, people[role], role);
      return made;
    },
  };
}

export interface WriteOperation {
  name: string;
  run(ctx: ServiceContext, w: WriteWorld): Promise<unknown>;
}

/** The writes that the access matrix doesn't have. An admin can do each of them in a new `WriteWorld`. */
export const WRITES: WriteOperation[] = [
  {
    name: 'create a project',
    run: (ctx, w) => createProject(ctx, { key: `${w.key}N`, name: 'New', defaultType: 'Task' }),
  },
  {
    name: 'change all of a project',
    run: (ctx, w) =>
      updateProject(ctx, w.key, {
        name: 'new',
        description: 'new',
        visibility: 'public',
        defaultType: 'Bug',
        archived: true,
      }),
  },
  {
    name: 'set the default type',
    run: (ctx, w) => updateProject(ctx, w.key, { defaultType: 'Bug' }),
  },
  { name: 'change nothing of a project', run: (ctx, w) => updateProject(ctx, w.key, {}) },
  { name: 'archive a project', run: (ctx, w) => updateProject(ctx, w.key, { archived: true }) },

  {
    name: "change a member's role",
    run: (ctx, w) => updateMember(ctx, w.key, '@bot', { role: 'viewer' }),
  },
  { name: 'remove a member', run: (ctx, w) => removeMember(ctx, w.key, '@bot') },
  {
    name: 'add a group grant',
    run: (ctx, w) => setGroupGrant(ctx, w.key, 'writers', { role: 'editor' }),
  },
  {
    name: 'change a group grant',
    run: (ctx, w) => setGroupGrant(ctx, w.key, 'readers', { role: 'editor' }),
  },
  { name: 'remove a group grant', run: (ctx, w) => removeGroupGrant(ctx, w.key, 'readers') },
  { name: 'remove a repository in use', run: (ctx, w) => removeRepo(ctx, w.key, 'acme/site') },

  { name: 'change a label', run: (ctx, w) => updateLabel(ctx, w.labelId, { name: 'renamed' }) },
  { name: 'delete a label', run: (ctx, w) => deleteLabel(ctx, w.labelId) },
  {
    name: 'create a status',
    run: (ctx, w) =>
      createStatus(ctx, w.key, { name: 'Blocked', category: 'started', color: '#ff0000' }),
  },
  {
    name: 'change a status',
    run: (ctx, w) => updateStatus(ctx, w.statusIds[0]!, { name: 'Later' }),
  },
  {
    name: 'delete a status in use',
    run: (ctx, w) => deleteStatus(ctx, w.statusIds[1]!, { moveIssuesTo: 'Backlog' }),
  },
  {
    name: 'reorder statuses',
    run: (ctx, w) => reorderStatuses(ctx, w.key, [...w.statusIds].reverse()),
  },
  {
    name: 'create an issue type',
    run: (ctx, w) => createIssueType(ctx, w.key, { name: 'Epic', color: '#ff0000' }),
  },
  {
    name: 'change an issue type',
    run: (ctx, w) => updateIssueType(ctx, w.typeIds[0]!, { name: 'Story' }),
  },
  {
    name: 'delete an issue type in use',
    run: (ctx, w) => deleteIssueType(ctx, w.typeIds[1]!, { moveIssuesTo: w.typeIds[0]! }),
  },
  {
    name: 'reorder issue types',
    run: (ctx, w) => reorderIssueTypes(ctx, w.key, [...w.typeIds].reverse()),
  },

  {
    name: 'create a field',
    run: (ctx, w) =>
      createCustomField(ctx, w.key, {
        key: 'risk',
        name: 'Risk',
        type: 'select',
        options: [{ value: 'high' }],
      }),
  },
  {
    name: 'change a field',
    run: (ctx, w) => updateCustomField(ctx, w.fieldId, { name: 'Level', archived: true }),
  },
  {
    name: 'add an option to a field',
    run: (ctx, w) => addFieldOption(ctx, w.selectId, { value: 'l' }),
  },
  {
    name: "change a field's option",
    run: (ctx, w) => updateFieldOption(ctx, w.optionId, { label: 'Small' }),
  },

  {
    name: 'make a personal view',
    run: (ctx, w) => createView(ctx, w.key, { name: 'v', layout: 'board', shared: false }),
  },
  {
    name: 'make a shared view',
    run: (ctx, w) => createView(ctx, w.key, { name: 'v', layout: 'list', shared: true }),
  },
  {
    name: 'change a shared view',
    run: (ctx, w) => updateView(ctx, w.sharedViewIds[0]!, { name: 'renamed' }),
  },
  { name: 'change an own view', run: (ctx, w) => updateView(ctx, w.ownViewId, { name: 'again' }) },
  {
    name: 'delete the shared views, and the last one',
    async run(ctx, w) {
      for (const id of w.sharedViewIds) await deleteView(ctx, id);
    },
  },
  { name: 'delete an own view', run: (ctx, w) => deleteView(ctx, w.ownViewId) },

  {
    name: 'create an issue with everything',
    run: (ctx, w) =>
      createIssue(ctx, w.key, {
        title: 'full',
        status: 'Todo',
        type: 'Bug',
        assignee: '@bot',
        parent: w.issue,
        repo: 'acme/site',
        labels: ['first'],
        customFields: { tier: 'gold', size: 's' },
      }),
  },
  {
    name: 'change much of an issue',
    run: (ctx, w) =>
      updateIssue(ctx, w.second, {
        status: 'Done',
        type: 'Task',
        assignee: '@bot',
        parent: w.issue,
        repo: 'acme/site',
        addLabels: ['first'],
        customFields: { size: 'm' },
      }),
  },
  {
    name: 'change several issues',
    run: (ctx, w) => bulkUpdateIssues(ctx, [w.second, w.child], { priority: 1, parent: w.issue }),
  },
  {
    name: 'move an issue after another',
    run: (ctx, w) => moveIssue(ctx, w.issue, { afterId: w.second }),
  },
  {
    name: 'move an issue before another',
    run: (ctx, w) => moveIssue(ctx, w.issue, { beforeId: w.second }),
  },
  {
    name: 'move an issue to another column',
    run: (ctx, w) => moveIssue(ctx, w.issue, { status: 'In Progress', position: 'bottom' }),
  },
  { name: 'trash an issue', run: (ctx, w) => deleteIssue(ctx, w.issue) },
  { name: 'restore an issue', run: (ctx, w) => restoreIssue(ctx, w.trashed) },
  {
    name: 'delete an issue for good',
    run: (ctx, w) => deleteIssue(ctx, w.issue, { permanent: true }),
  },
  {
    name: 'link an issue to one elsewhere',
    run: (ctx, w) => createLink(ctx, w.second, { type: 'blocks', target: w.foreign }),
  },
  { name: 'remove a link to one elsewhere', run: (ctx, w) => deleteLink(ctx, w.foreignLinkId) },
  {
    name: "change somebody else's comment",
    run: (ctx, w) => updateComment(ctx, w.commentId, { body: 'changed' }),
  },
  {
    name: 'change an own comment',
    run: (ctx, w) => updateComment(ctx, w.ownCommentId, { body: 'changed' }),
  },
  { name: 'attach a file', run: (ctx, w) => uploadAttachment(ctx, noBlobs, w.issue, file) },
  {
    name: 'attach a file to a comment',
    run: (ctx, w) =>
      uploadAttachment(ctx, noBlobs, w.issue, { ...file, commentId: w.ownCommentId }),
  },
  {
    name: "delete somebody else's attachment",
    run: (ctx, w) => deleteAttachment(ctx, noBlobs, w.attachmentId),
  },
  {
    name: 'delete an own attachment',
    run: (ctx, w) => deleteAttachment(ctx, noBlobs, w.ownAttachmentId),
  },

  {
    name: 'create a webhook for a project',
    run: (ctx, w) =>
      createWebhook(ctx, { url: 'https://example.com/new', project: w.key }, webhookPolicy),
  },
  {
    name: 'change a webhook',
    run: (ctx, w) =>
      updateWebhook(ctx, w.webhookId, { description: 'new', project: w.key }, webhookPolicy),
  },
  { name: "rotate a webhook's secret", run: (ctx, w) => rotateWebhookSecret(ctx, w.webhookId) },
  { name: 'deliver again', run: (ctx, w) => redeliverWebhook(ctx, w.deliveryId) },
  { name: 'delete a webhook', run: (ctx, w) => deleteWebhook(ctx, w.webhookId) },

  {
    name: 'create a person',
    run: (ctx, w) => createUser(ctx, { handle: `${w.key}-new`, name: 'New' }),
  },
  { name: 'change yourself', run: (ctx) => updateUser(ctx, 'me', { name: ctx.actor.name }) },
  {
    name: 'change all of a person',
    run: (ctx, w) =>
      updateUser(ctx, w.personId, {
        handle: `${w.key}-renamed`,
        name: 'Renamed',
        role: 'admin',
        deactivated: true,
      }),
  },
  {
    name: 'let an own agent inherit',
    run: (ctx, w) => updateUser(ctx, w.ownAgentId, { inheritsOwnerAccess: true }),
  },
];
