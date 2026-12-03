import {
  type Database,
  type Kysely,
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
  type ProjectRepo,
  type ProjectWithAccess,
  type StatusCategory,
  type UpdateProjectInput,
  UpdateProjectInputSchema,
} from '@poietic-tech/issues-schema';
import { type AccessLevel, projectLevel, projectLevels, whereReadable } from '../access.ts';
import { nowIso, type ServiceContext } from '../context.ts';
import { conflict, isUniqueViolation, notFound, parseInput } from '../errors.ts';
import { diff, recordEvent } from '../events.ts';
import { toProject, toStatus } from '../mappers.ts';
import { requireAdmin } from '../permissions.ts';
import { getIssueTypeRow, getProjectRow } from '../refs.ts';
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

type Exec = Kysely<Database>;

/**
 * The project plus the actor's access to it (pass `known` to skip the lookup). A readable project never has
 * level `none`; `read` is the type-only fallback.
 */
async function withAccess(
  ctx: ServiceContext,
  db: Exec,
  row: Selectable<Database['projects']>,
  repos?: ProjectRepo[],
  known?: AccessLevel,
): Promise<ProjectWithAccess> {
  const level = known ?? (await projectLevel(ctx, db, row));
  const linked = repos ?? (await reposOf(db, [row.id])).get(row.id) ?? [];
  return { ...toProject(row, linked), myAccess: level === 'none' ? 'read' : level };
}

export async function listProjects(
  ctx: ServiceContext,
  opts: { includeArchived?: boolean } = {},
): Promise<ProjectWithAccess[]> {
  let q = ctx.db.kysely.selectFrom('projects').selectAll().orderBy('key');
  if (!opts.includeArchived) q = q.where('archived_at', 'is', null);
  q = await whereReadable(ctx, ctx.db.kysely, q, 'id');
  const rows = await q.execute();
  const repos = await reposOf(
    ctx.db.kysely,
    rows.map((r) => r.id),
  );
  const levels = await projectLevels(ctx, ctx.db.kysely, rows);
  return Promise.all(
    rows.map((r) => withAccess(ctx, ctx.db.kysely, r, repos.get(r.id) ?? [], levels.get(r.id))),
  );
}

export async function getProject(ctx: ServiceContext, ref: string): Promise<ProjectWithAccess> {
  return withAccess(ctx, ctx.db.kysely, await getProjectRow(ctx, ctx.db.kysely, ref, 'read'));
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
  requireAdmin(ctx, 'create projects');
  const data = parseInput(CreateProjectInputSchema, input);
  const defaultTypeName = data.defaultType == null ? null : seededDefaultType(data.defaultType);
  const now = nowIso(ctx);
  try {
    return await withWriteTx(ctx.db, async (tx) => {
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
      return withAccess(ctx, tx, created, project.repos);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict(`A project with key "${data.key}" already exists`);
    throw error;
  }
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
  if (patch.archived !== undefined) requireAdmin(ctx, 'archive projects');
  return withWriteTx(ctx.db, async (tx) => {
    const needsManage =
      patch.name !== undefined || patch.description !== undefined || patch.visibility !== undefined;
    // The default type is part of managing the project's types, which editors do (ADR 0040).
    const row = await getProjectRow(ctx, tx, ref, needsManage ? 'manage' : 'write');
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
    return withAccess(ctx, tx, updated, repos);
  });
}
