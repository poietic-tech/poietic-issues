import { type Tx, withWriteTx } from '@poietic-tech/issues-db';
import {
  type CreateIssueTypeInput,
  CreateIssueTypeInputSchema,
  DEFAULT_ISSUE_TYPES,
  type IssueType,
  type UpdateIssueTypeInput,
  UpdateIssueTypeInputSchema,
} from '@poietic-tech/issues-schema';
import { nowIso, type ServiceContext } from '../context.ts';
import { conflict, isUniqueViolation, notFound, parseInput, validationError } from '../errors.ts';
import { diff, recordEvent } from '../events.ts';
import { toIssueType, toProject } from '../mappers.ts';
import { getIssueTypeRow, getProjectRow, requireProjectId } from '../refs.ts';
import { reposOf } from './repos.ts';

/** Defined in the schema package so the web app's create-project dialog can offer them (ADR 0040). */
export { DEFAULT_ISSUE_TYPES };

/** A project's issue types, in their display order. */
export async function listIssueTypes(
  ctx: ServiceContext,
  projectRef: string,
): Promise<IssueType[]> {
  const project = await getProjectRow(ctx, ctx.db.kysely, projectRef, 'read');
  const rows = await ctx.db.kysely
    .selectFrom('issue_types')
    .selectAll()
    .where('project_id', '=', project.id)
    .orderBy('position')
    .orderBy('id')
    .execute();
  return rows.map(toIssueType);
}

async function typeRowById(db: Tx, id: string) {
  const row = await db
    .selectFrom('issue_types')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) throw notFound('IssueType', id);
  return row;
}

/**
 * Inserts the default types into a new project, recording `issue_type.created` for each. `presetIds` gives
 * some of them (by name) an id chosen in advance, so the project can name its default type before it exists.
 */
export async function createDefaultIssueTypes(
  tx: Tx,
  ctx: ServiceContext,
  projectId: string,
  presetIds: ReadonlyMap<string, string> = new Map(),
): Promise<void> {
  const now = nowIso(ctx);
  for (const [position, t] of DEFAULT_ISSUE_TYPES.entries()) {
    const row = await tx
      .insertInto('issue_types')
      .values({
        id: presetIds.get(t.name) ?? ctx.ids('issueType'),
        project_id: projectId,
        name: t.name,
        color: t.color,
        position,
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await recordEvent(tx, ctx, 'issue_type.created', {
      projectId,
      data: { issueType: toIssueType(row) },
    });
  }
}

export async function createIssueType(
  ctx: ServiceContext,
  projectRef: string,
  input: CreateIssueTypeInput,
): Promise<IssueType> {
  const data = parseInput(CreateIssueTypeInputSchema, input);
  try {
    return await withWriteTx(ctx.db, async (tx) => {
      const project = await getProjectRow(ctx, tx, projectRef, 'write');
      const existing = await tx
        .selectFrom('issue_types')
        .select('id')
        .where('project_id', '=', project.id)
        .execute();
      const position = Math.min(data.position ?? existing.length, existing.length);
      const now = nowIso(ctx);
      // Shift later types down to make room.
      await tx
        .updateTable('issue_types')
        .set((eb) => ({ position: eb('position', '+', 1) }))
        .where('project_id', '=', project.id)
        .where('position', '>=', position)
        .execute();
      const row = await tx
        .insertInto('issue_types')
        .values({
          id: ctx.ids('issueType'),
          project_id: project.id,
          name: data.name,
          color: data.color,
          position,
          created_at: now,
          updated_at: now,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const issueType = toIssueType(row);
      await recordEvent(tx, ctx, 'issue_type.created', {
        projectId: project.id,
        data: { issueType },
      });
      return issueType;
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw conflict(`An issue type named "${data.name}" already exists in this project`);
    throw error;
  }
}

export async function updateIssueType(
  ctx: ServiceContext,
  typeId: string,
  input: UpdateIssueTypeInput,
): Promise<IssueType> {
  const patch = parseInput(UpdateIssueTypeInputSchema, input);
  try {
    return await withWriteTx(ctx.db, async (tx) => {
      const row = await typeRowById(tx, typeId);
      await requireProjectId(ctx, tx, row.project_id, 'write', 'IssueType', typeId);
      const before = toIssueType(row);
      const updated = await tx
        .updateTable('issue_types')
        .set({ ...patch, updated_at: nowIso(ctx) })
        .where('id', '=', row.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      const issueType = toIssueType(updated);
      const changes = diff(before, issueType, ['name', 'color']);
      if (Object.keys(changes).length > 0)
        await recordEvent(tx, ctx, 'issue_type.updated', {
          projectId: issueType.projectId,
          data: { issueType, changes },
        });
      return issueType;
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw conflict(`An issue type named "${patch.name}" already exists in this project`);
    throw error;
  }
}

/**
 * Deletes an issue type. Its issues (trashed ones included) are left with no type, or move to `moveIssuesTo`
 * (another type's id or name in the same project) when it is given.
 */
export async function deleteIssueType(
  ctx: ServiceContext,
  typeId: string,
  opts: { moveIssuesTo?: string } = {},
): Promise<IssueType> {
  return withWriteTx(ctx.db, async (tx) => {
    const row = await typeRowById(tx, typeId);
    await requireProjectId(ctx, tx, row.project_id, 'write', 'IssueType', typeId);
    let targetId: string | null = null;
    if (opts.moveIssuesTo) {
      const target = await getIssueTypeRow(tx, row.project_id, opts.moveIssuesTo);
      if (target.id === row.id) throw validationError('moveIssuesTo must be a different type');
      targetId = target.id;
    }
    await tx
      .updateTable('issues')
      .set((eb) => ({
        type_id: targetId,
        version: eb('version', '+', 1),
        updated_at: nowIso(ctx),
      }))
      .where('type_id', '=', row.id)
      .execute();
    await moveProjectDefault(tx, ctx, row.project_id, row.id, targetId);
    await tx.deleteFrom('issue_types').where('id', '=', row.id).execute();
    await compactPositions(tx, row.project_id);
    const issueType = toIssueType(row);
    await recordEvent(tx, ctx, 'issue_type.deleted', {
      projectId: row.project_id,
      data: { issueType },
    });
    return issueType;
  });
}

/**
 * When the deleted type was the project's default, the default follows its issues: to `targetId`, or to none
 * (ADR 0040). Done here rather than left to the foreign key's `set null`, so it is recorded as `project.updated`.
 */
async function moveProjectDefault(
  tx: Tx,
  ctx: ServiceContext,
  projectId: string,
  deletedId: string,
  targetId: string | null,
): Promise<void> {
  const project = await tx
    .selectFrom('projects')
    .selectAll()
    .where('id', '=', projectId)
    .executeTakeFirstOrThrow();
  if (project.default_type_id !== deletedId) return;
  const updated = await tx
    .updateTable('projects')
    .set({ default_type_id: targetId, updated_at: nowIso(ctx) })
    .where('id', '=', projectId)
    .returningAll()
    .executeTakeFirstOrThrow();
  const repos = (await reposOf(tx, [projectId])).get(projectId) ?? [];
  await recordEvent(tx, ctx, 'project.updated', {
    projectId,
    data: {
      project: toProject(updated, repos),
      changes: { defaultTypeId: { from: deletedId, to: targetId } },
    },
  });
}

async function compactPositions(tx: Tx, projectId: string) {
  const rows = await tx
    .selectFrom('issue_types')
    .select('id')
    .where('project_id', '=', projectId)
    .orderBy('position')
    .orderBy('id')
    .execute();
  for (const [position, r] of rows.entries())
    await tx.updateTable('issue_types').set({ position }).where('id', '=', r.id).execute();
}

/** Sets the order of a project's issue types. `ids` must list every type exactly once. */
export async function reorderIssueTypes(
  ctx: ServiceContext,
  projectRef: string,
  ids: string[],
): Promise<IssueType[]> {
  return withWriteTx(ctx.db, async (tx) => {
    const project = await getProjectRow(ctx, tx, projectRef, 'write');
    const rows = await tx
      .selectFrom('issue_types')
      .selectAll()
      .where('project_id', '=', project.id)
      .execute();
    const known = new Set(rows.map((r) => r.id));
    if (
      ids.length !== rows.length ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => known.has(id))
    )
      throw validationError('ids must list every issue type of the project exactly once');
    const now = nowIso(ctx);
    for (const [position, id] of ids.entries())
      await tx
        .updateTable('issue_types')
        .set({ position, updated_at: now })
        .where('id', '=', id)
        .execute();
    const updated = await tx
      .selectFrom('issue_types')
      .selectAll()
      .where('project_id', '=', project.id)
      .orderBy('position')
      .execute();
    for (const r of updated) {
      const before = rows.find((b) => b.id === r.id)!;
      if (before.position !== r.position)
        await recordEvent(tx, ctx, 'issue_type.updated', {
          projectId: project.id,
          data: {
            issueType: toIssueType(r),
            changes: { position: { from: before.position, to: r.position } },
          },
        });
    }
    return updated.map(toIssueType);
  });
}
