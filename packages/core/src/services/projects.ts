import {
  type Database,
  type Selectable,
  type Tx,
  toJson,
  withWriteTx,
} from '@poietic-tech/issues-db';
import {
  type CreateProjectInput,
  CreateProjectInputSchema,
  DEFAULT_ISSUE_TYPES,
  defaultViewConfig,
  type IssuesAction,
  PROJECT_ACTIONS,
  type ProjectAccess,
  type ProjectWithAccess,
  type StatusCategory,
  type UpdateProjectInput,
  UpdateProjectInputSchema,
} from '@poietic-tech/issues-schema';
import { requireAppAction } from '../access/permissions.ts';
import { writeTo } from '../access/targets.ts';
import { whereAllowed } from '../access/where-allowed.ts';
import { nowIso, type ServiceContext } from '../context.ts';
import { conflict, isUniqueViolation, notFound, parseInput } from '../errors.ts';
import { diff, recordEvent } from '../events.ts';
import { toProject, toStatus } from '../mappers.ts';
import { aProject, findProjectFor, getIssueTypeRow } from '../refs.ts';
import { createDefaultIssueTypes } from './issue-types.ts';
import { reposOf } from './repos.ts';

/** Workflow every new project starts with. Statuses are fully editable afterwards. */
export const DEFAULT_STATUSES: ReadonlyArray<{
  name: string;
  category: StatusCategory;
  color: string;
}> = [
  { name: 'Backlog', category: 'backlog', color: '#95a2b3' },
  { name: 'Todo', category: 'unstarted', color: '#e2e2e2' },
  { name: 'In Progress', category: 'started', color: '#f2c94c' },
  { name: 'In Review', category: 'started', color: '#5e6ad2' },
  { name: 'Done', category: 'completed', color: '#4cb782' },
  { name: 'Canceled', category: 'canceled', color: '#95a2b3' },
];

type ProjectRow = Selectable<Database['projects']>;

/** Sums up what somebody can do in a project that they can see. */
function accessOf(can: readonly IssuesAction[]): ProjectAccess {
  if (can.includes('project.configure')) return 'manage';
  return can.includes('project.edit') ? 'write' : 'read';
}

/**
 * Projects with what the actor can do in each. It costs the same number of questions and queries for any number of them.
 * Never in a write transaction: it asks for permissions.
 */
async function withAccess(ctx: ServiceContext, rows: ProjectRow[]): Promise<ProjectWithAccess[]> {
  const ids = rows.map((r) => r.id);
  const repos = await reposOf(ctx.db.kysely, ids);
  const allowed = new Map<IssuesAction, Set<string>>();
  for (const action of PROJECT_ACTIONS)
    allowed.set(action, await ctx.permissions.hints(action, ids));
  return rows.map((r) => {
    const can = PROJECT_ACTIONS.filter((action) => allowed.get(action)!.has(r.id));
    return { ...toProject(r, repos.get(r.id) ?? []), myAccess: accessOf(can), can };
  });
}

export async function listProjects(
  ctx: ServiceContext,
  opts: { includeArchived?: boolean } = {},
): Promise<ProjectWithAccess[]> {
  let q = ctx.db.kysely
    .selectFrom('projects as p')
    .selectAll('p')
    .where(whereAllowed(await ctx.permissions.filter('project.view'), { project: 'p.id' }))
    .orderBy('p.key');
  if (!opts.includeArchived) q = q.where('p.archived_at', 'is', null);
  return withAccess(ctx, await q.execute());
}

export async function getProject(ctx: ServiceContext, ref: string): Promise<ProjectWithAccess> {
  const row = await findProjectFor(ctx, ctx.db.kysely, ref, 'project.view');
  const [project] = await withAccess(ctx, [row]);
  return project!;
}

/**
 * The default type a new project asks for, among the types it will start with (ADR 0040). Matches a name the
 * way `findIssueType` does (trimmed, case-insensitive). An id can't name a type that does not exist yet, so it
 * is not found, like a type of another project in PATCH.
 */
function seededDefaultType(ref: string): string {
  const needle = ref.trim().toLowerCase();
  const match = DEFAULT_ISSUE_TYPES.find((t) => t.name.toLowerCase() === needle);
  if (!match) throw notFound('IssueType', ref);
  return match.name;
}

/**
 * Creates a project with the default workflow, issue types and two shared views (list + board), and
 * optionally one of those types as its default. Admin only.
 */
export async function createProject(
  ctx: ServiceContext,
  input: CreateProjectInput,
): Promise<ProjectWithAccess> {
  await requireAppAction(ctx, 'app.create_project');
  const data = parseInput(CreateProjectInputSchema, input);
  const defaultTypeName = data.defaultType == null ? null : seededDefaultType(data.defaultType);
  const now = nowIso(ctx);
  let made: ProjectRow;
  try {
    made = await withWriteTx(ctx.db, async (tx) => {
      const row = await tx
        .insertInto('projects')
        .values({
          id: ctx.ids('project'),
          key: data.key,
          name: data.name,
          description: data.description,
          visibility: data.visibility,
          next_issue_number: 1,
          created_at: now,
          updated_at: now,
          archived_at: null,
          default_type_id: null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      // The default type's id is chosen now, so `project.created` carries the project as it ends up; the
      // column is set once the type exists (its foreign key needs it).
      const presetIds = new Map<string, string>();
      if (defaultTypeName) presetIds.set(defaultTypeName, ctx.ids('issueType'));
      const created = defaultTypeName
        ? { ...row, default_type_id: presetIds.get(defaultTypeName)! }
        : row;
      const project = toProject(created);
      await recordEvent(tx, ctx, 'project.created', { projectId: project.id, data: { project } });
      await createDefaults(tx, ctx, project.id, presetIds);
      if (created.default_type_id)
        await tx
          .updateTable('projects')
          .set({ default_type_id: created.default_type_id })
          .where('id', '=', row.id)
          .execute();
      return created;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict(`A project with key "${data.key}" already exists`);
    throw error;
  }
  const [project] = await withAccess(ctx, [made]);
  return project!;
}

async function createDefaults(
  tx: Tx,
  ctx: ServiceContext,
  projectId: string,
  presetTypeIds: ReadonlyMap<string, string>,
): Promise<void> {
  const now = nowIso(ctx);
  for (const [position, s] of DEFAULT_STATUSES.entries()) {
    const row = await tx
      .insertInto('statuses')
      .values({
        id: ctx.ids('status'),
        project_id: projectId,
        name: s.name,
        category: s.category,
        color: s.color,
        position,
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await recordEvent(tx, ctx, 'status.created', { projectId, data: { status: toStatus(row) } });
  }
  await createDefaultIssueTypes(tx, ctx, projectId, presetTypeIds);
  const views = [
    { name: 'All issues', layout: 'list' as const },
    { name: 'Board', layout: 'board' as const },
  ];
  for (const [position, v] of views.entries()) {
    await tx
      .insertInto('views')
      .values({
        id: ctx.ids('view'),
        project_id: projectId,
        owner_id: null,
        name: v.name,
        layout: v.layout,
        config: toJson(defaultViewConfig(v.layout)),
        position,
        created_at: now,
        updated_at: now,
      })
      .execute();
  }
}

export async function updateProject(
  ctx: ServiceContext,
  ref: string,
  input: UpdateProjectInput,
): Promise<ProjectWithAccess> {
  const patch = parseInput(UpdateProjectInputSchema, input);
  const actions: IssuesAction[] = [];
  if (patch.archived !== undefined) actions.push('project.archive');
  if (patch.name !== undefined || patch.description !== undefined)
    actions.push('project.configure');
  if (patch.visibility !== undefined) actions.push('project.share');
  // The default type is part of managing the project's types, which editors do (ADR 0040).
  if (patch.defaultType !== undefined || actions.length === 0) actions.push('project.edit');
  const updated = await writeTo(ctx, actions, aProject(ref), async (tx, row) => {
    const defaultTypeId =
      patch.defaultType === undefined
        ? undefined
        : patch.defaultType === null
          ? null
          : (await getIssueTypeRow(tx, row.id, patch.defaultType)).id;
    const repos = (await reposOf(tx, [row.id])).get(row.id) ?? [];
    const before = toProject(row, repos);
    const now = nowIso(ctx);
    const updated = await tx
      .updateTable('projects')
      .set({
        ...(patch.name !== undefined && { name: patch.name }),
        ...(patch.description !== undefined && { description: patch.description }),
        ...(patch.visibility !== undefined && { visibility: patch.visibility }),
        ...(patch.archived !== undefined && {
          archived_at: patch.archived ? (row.archived_at ?? now) : null,
        }),
        ...(defaultTypeId !== undefined && { default_type_id: defaultTypeId }),
        updated_at: now,
      })
      .where('id', '=', row.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    const project = toProject(updated, repos);
    const changes = diff(before, project, [
      'name',
      'description',
      'visibility',
      'archivedAt',
      'defaultTypeId',
    ]);
    if (Object.keys(changes).length > 0)
      await recordEvent(tx, ctx, 'project.updated', {
        projectId: project.id,
        data: { project, changes },
      });
    return updated;
  });
  const [project] = await withAccess(ctx, [updated]);
  return project!;
}
