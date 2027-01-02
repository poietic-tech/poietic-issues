import { expect } from 'vitest';
import type { ServiceContext } from './context.ts';
import { createComment, deleteComment, listComments } from './services/comments.ts';
import { deleteCustomField, listCustomFields } from './services/custom-fields.ts';
import { createIssue, getIssue, listIssues, updateIssue } from './services/issues.ts';
import { createLabel, listLabels } from './services/labels.ts';
import { deleteLink, listIssueLinks } from './services/links.ts';
import { addMember, listMembers } from './services/members.ts';
import { getProject, updateProject } from './services/projects.ts';
import { addRepo } from './services/repos.ts';

/**
 * The access matrix of ADR 0021 as data. Rows are operations, columns are actor x visibility, and each
 * cell is `OK` or the exact error code the operation must fail with. An `OK` cell also checks, as the admin,
 * that the operation did what it says (`effect`), so a call that resolves without acting cannot pass.
 *
 * Every cell runs against its own fresh project, so mutations in one cell can never change another, and
 * the cells can run in any order.
 *
 * "Deactivated user": a deactivated user's request resolves to the anonymous actor at the HTTP layer, so
 * the anonymous column covers that. In core the other way to lose access is losing the membership, so
 * `removed` is a member whose membership was taken away again.
 */

export const OK = 'ok';
const NF = 'NOT_FOUND';
const FB = 'FORBIDDEN';
const UN = 'UNAUTHENTICATED';
export type Expected = typeof OK | typeof NF | typeof FB | typeof UN;

export const ACTORS = [
  'admin',
  'manager',
  'editor',
  'viewer',
  'nonMember',
  'anonymous',
  'removed',
] as const;
export type ActorName = (typeof ACTORS)[number];
export type Visibility = 'public' | 'private';

/** One entry per actor, in `ACTORS` order. */
type Column = readonly [Expected, Expected, Expected, Expected, Expected, Expected, Expected];

export interface Operation {
  name: string;
  public: Column;
  private: Column;
  run(ctx: ServiceContext, w: World): Promise<unknown>;
  /** Asserts the operation's effect after an `OK` cell: `admin` reads the state, `result` is what `run` returned. */
  effect(admin: ServiceContext, w: World, result: unknown): Promise<void> | void;
}

/** The fixed data a cell's project starts with. */
export interface World {
  key: string;
  issue: string;
  /** Written by `author`, who is neither of the acting users. */
  commentId: string;
  linkId: string;
  fieldId: string;
  visibility: Visibility;
}

// Columns:                                  admin manager editor viewer nonMember anonymous removed
const READ: Column = [OK, OK, OK, OK, OK, OK, OK];
const PRIVATE_READ: Column = [OK, OK, OK, OK, NF, NF, NF];
const PUBLIC_WRITE: Column = [OK, OK, OK, FB, FB, UN, FB];
const PRIVATE_WRITE: Column = [OK, OK, OK, FB, NF, NF, NF];
const PUBLIC_MANAGE: Column = [OK, OK, FB, FB, FB, UN, FB];
const PRIVATE_MANAGE: Column = [OK, OK, FB, FB, NF, NF, NF];

export const OPERATIONS: Operation[] = [
  {
    name: 'read project',
    public: READ,
    private: PRIVATE_READ,
    run: (ctx, w) => getProject(ctx, w.key),
    effect: (_, w, project) => expect(project).toMatchObject({ key: w.key }),
  },
  {
    name: 'list issues',
    public: READ,
    private: PRIVATE_READ,
    run: (ctx, w) => listIssues(ctx, { project: w.key }),
    effect: (_, w, page) =>
      expect((page as { data: { key: string }[] }).data.map((i) => i.key)).toContain(w.issue),
  },
  {
    name: 'read issue',
    public: READ,
    private: PRIVATE_READ,
    run: (ctx, w) => getIssue(ctx, w.issue),
    effect: (_, w, issue) => expect(issue).toMatchObject({ key: w.issue }),
  },
  {
    name: 'create issue',
    public: PUBLIC_WRITE,
    private: PRIVATE_WRITE,
    run: (ctx, w) => createIssue(ctx, w.key, { title: 'new' }),
    effect: async (admin, _, created) =>
      expect(await getIssue(admin, (created as { key: string }).key)).toMatchObject({
        title: 'new',
      }),
  },
  {
    name: 'update issue',
    public: PUBLIC_WRITE,
    private: PRIVATE_WRITE,
    run: (ctx, w) => updateIssue(ctx, w.issue, { title: 'renamed' }),
    effect: async (admin, w) =>
      expect(await getIssue(admin, w.issue)).toMatchObject({ title: 'renamed' }),
  },
  {
    name: 'create comment',
    public: PUBLIC_WRITE,
    private: PRIVATE_WRITE,
    run: (ctx, w) => createComment(ctx, w.issue, { body: 'hello' }),
    effect: async (admin, w) =>
      expect((await listComments(admin, w.issue)).map((c) => c.body)).toContain('hello'),
  },
  {
    // Editors may only change their own comments; moderating someone else's needs manage.
    name: "delete someone else's comment",
    public: PUBLIC_MANAGE,
    private: PRIVATE_MANAGE,
    run: (ctx, w) => deleteComment(ctx, w.commentId),
    effect: async (admin, w) =>
      expect((await listComments(admin, w.issue)).map((c) => c.id)).not.toContain(w.commentId),
  },
  {
    name: 'create label',
    public: PUBLIC_WRITE,
    private: PRIVATE_WRITE,
    run: (ctx, w) => createLabel(ctx, w.key, { name: 'bug' }),
    effect: async (admin, w) =>
      expect((await listLabels(admin, w.key)).map((l) => l.name)).toContain('bug'),
  },
  {
    name: 'delete custom field',
    public: PUBLIC_MANAGE,
    private: PRIVATE_MANAGE,
    run: (ctx, w) => deleteCustomField(ctx, w.fieldId),
    effect: async (admin, w) =>
      expect((await listCustomFields(admin, w.key)).map((f) => f.id)).not.toContain(w.fieldId),
  },
  {
    name: 'change visibility',
    public: PUBLIC_MANAGE,
    private: PRIVATE_MANAGE,
    run: (ctx, w) =>
      updateProject(ctx, w.key, { visibility: w.visibility === 'public' ? 'private' : 'public' }),
    effect: async (admin, w) =>
      expect((await getProject(admin, w.key)).visibility).toBe(
        w.visibility === 'public' ? 'private' : 'public',
      ),
  },
  {
    name: 'add member',
    public: PUBLIC_MANAGE,
    private: PRIVATE_MANAGE,
    run: (ctx, w) => addMember(ctx, w.key, { user: '@newcomer', role: 'viewer' }),
    effect: async (admin, w) =>
      expect((await listMembers(admin, w.key)).map((m) => [m.user.handle, m.role])).toContainEqual([
        'newcomer',
        'viewer',
      ]),
  },
  {
    name: 'add repo',
    public: PUBLIC_MANAGE,
    private: PRIVATE_MANAGE,
    run: (ctx, w) => addRepo(ctx, w.key, { repo: 'acme/app' }),
    effect: async (admin, w) =>
      expect((await getProject(admin, w.key)).repos.map((r) => r.fullName)).toEqual(['acme/app']),
  },
  {
    // Needs write on one end of the link; the link is stored within the one project here.
    name: 'delete link',
    public: PUBLIC_WRITE,
    private: PRIVATE_WRITE,
    run: (ctx, w) => deleteLink(ctx, w.linkId),
    effect: async (admin, w) =>
      expect((await listIssueLinks(admin, w.issue)).map((l) => l.id)).not.toContain(w.linkId),
  },
];
