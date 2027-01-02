import { type Database, type Selectable, sql, toJson } from '@poietic-tech/issues-db';
import {
  type CreateViewInput,
  CreateViewInputSchema,
  defaultViewConfig,
  isIdOf,
  type UpdateViewInput,
  UpdateViewInputSchema,
  type View,
} from '@poietic-tech/issues-schema';
import { guardedWrite } from '../access/guarded-write.ts';
import { requireAction } from '../access/permissions.ts';
import { factsOf, findFor, requireOn, rowOf, type Target, writeTo } from '../access/targets.ts';
import { whereAllowed } from '../access/where-allowed.ts';
import { nowIso, type ServiceContext } from '../context.ts';
import { parseInput } from '../errors.ts';
import { toView } from '../mappers.ts';
import { aProject, findProjectFor } from '../refs.ts';

/**
 * The tracker's own actor may do everything, and nobody is asked about it. But somebody's personal view is theirs alone,
 * so it isn't there for that actor either.
 */
const isHidden = ({ actor }: ServiceContext, view: { owner_id: string | null }) =>
  actor.kind === 'system' && view.owner_id !== null && view.owner_id !== actor.id;

/** Views visible to the actor in a project: shared ones plus the actor's personal ones. */
export async function listViews(ctx: ServiceContext, projectRef: string): Promise<View[]> {
  const project = await findProjectFor(ctx, ctx.db.kysely, projectRef, 'project.view');
  const rows = await ctx.db.kysely
    .selectFrom('views as v')
    .selectAll('v')
    .where('v.project_id', '=', project.id)
    .where(
      whereAllowed(await ctx.permissions.filter('saved_view.view'), {
        project: 'v.project_id',
        people: { owner: 'v.owner_id' },
        flags: { shared: sql<boolean>`v.owner_id is null` },
      }),
    )
    .orderBy('v.position')
    .orderBy('v.created_at')
    .execute();
  return rows.filter((row) => !isHidden(ctx, row)).map(toView);
}

const aView = (ctx: ServiceContext, id: string): Target<Selectable<Database['views']>> => ({
  kind: 'View',
  ref: id,
  async find(db) {
    const row = isIdOf('view', id)
      ? await db.selectFrom('views').selectAll().where('id', '=', id).executeTakeFirst()
      : undefined;
    return row && !isHidden(ctx, row) ? row : undefined;
  },
  question: (row) => ({ in: row.project_id, owner: row.owner_id, shared: row.owner_id === null }),
});

export async function getView(ctx: ServiceContext, id: string): Promise<View> {
  return toView(await findFor(ctx, ctx.db.kysely, 'saved_view.view', aView(ctx, id)));
}

export async function createView(
  ctx: ServiceContext,
  projectRef: string,
  input: CreateViewInput,
): Promise<View> {
  const data = parseInput(CreateViewInputSchema, input);
  // A personal view is for anybody signed in who can see the project; a shared one changes the project for everyone.
  const action = data.shared ? 'project.configure' : 'project.save_view';
  return writeTo(ctx, action, aProject(projectRef), async (tx, project) => {
    const count = await tx
      .selectFrom('views')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('project_id', '=', project.id)
      .executeTakeFirstOrThrow();
    const now = nowIso(ctx);
    const row = await tx
      .insertInto('views')
      .values({
        id: ctx.ids('view'),
        project_id: project.id,
        owner_id: data.shared ? null : ctx.actor.id,
        name: data.name,
        layout: data.layout,
        config: toJson(data.config ?? defaultViewConfig(data.layout)),
        position: Number(count.n),
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toView(row);
  });
}

export async function updateView(
  ctx: ServiceContext,
  id: string,
  input: UpdateViewInput,
): Promise<View> {
  const patch = parseInput(UpdateViewInputSchema, input);
  return writeTo(ctx, 'saved_view.edit', aView(ctx, id), async (tx, row) => {
    const updated = await tx
      .updateTable('views')
      .set({
        ...(patch.name !== undefined && { name: patch.name }),
        ...(patch.config !== undefined && { config: toJson(patch.config) }),
        ...(patch.position !== undefined && { position: patch.position }),
        updated_at: nowIso(ctx),
      })
      .where('id', '=', row.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    return toView(updated);
  });
}

export async function deleteView(ctx: ServiceContext, id: string): Promise<View> {
  const target = aView(ctx, id);
  return guardedWrite(ctx, {
    async facts(db) {
      const view = await factsOf(db, target);
      if (!view?.shared) return { view, last: false };
      const other = await db
        .selectFrom('views')
        .select('id')
        .where('project_id', '=', view.in!)
        .where('owner_id', 'is', null)
        .where('id', '!=', id)
        .limit(1)
        .executeTakeFirst();
      return { view, last: !other };
    },
    async decide({ view, last }) {
      await requireOn(ctx, 'saved_view.edit', view, target);
      if (view && last) await requireAction(ctx, 'saved_view.delete_last_shared', view, target);
    },
    async write(tx) {
      const row = await rowOf(tx, target);
      await tx.deleteFrom('views').where('id', '=', row.id).execute();
      return toView(row);
    },
  });
}
