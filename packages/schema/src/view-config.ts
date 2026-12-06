import { z } from 'zod';
import { IssueFilterSchema, SortSpecSchema } from './filter.ts';

/** A list's columns by default: type sits with status and priority, as every issue has one (#100). */
export const DEFAULT_LIST_COLUMNS = [
  'key',
  'title',
  'status',
  'type',
  'priority',
  'assignee',
  'labels',
  'updatedAt',
] as const;
/** A board card's fields by default. */
export const DEFAULT_CARD_FIELDS = ['key', 'type', 'priority', 'assignee', 'labels'] as const;

/** The version 1 defaults, before type was a primary field (#100). */
const LEGACY_LIST_COLUMNS = [
  'key',
  'title',
  'status',
  'priority',
  'assignee',
  'labels',
  'updatedAt',
];
const LEGACY_CARD_FIELDS = ['key', 'priority', 'assignee', 'labels'];

const sameFields = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((f, i) => f === b[i]);

/**
 * Persisted configuration of a list or board view. Versioned: stored configs are passed through
 * {@link migrateViewConfig} so the shape can evolve without breaking saved views.
 */
export const ViewConfigSchema = z
  .object({
    version: z
      .union([z.literal(1), z.literal(2)])
      .default(2)
      .meta({
        description:
          'Config shape version. 2 added the issue type to the default columns and card fields; a stored 1 still on the old defaults gains it when read.',
      }),
    filter: IssueFilterSchema.default({ conditions: [] }),
    sort: z
      .array(SortSpecSchema)
      .max(5)
      .default([{ field: 'rank', dir: 'asc' }]),
    list: z
      .object({
        columns: z
          .array(z.object({ field: z.string(), width: z.number().int().positive().optional() }))
          .default(DEFAULT_LIST_COLUMNS.map((field) => ({ field }))),
        groupBy: z
          .string()
          .nullable()
          .default(null)
          .meta({ description: 'Groupable field key, or null.' }),
      })
      .default({ columns: [], groupBy: null }),
    board: z
      .object({
        groupBy: z
          .string()
          .default('status')
          .meta({ description: 'Groupable field key for columns.' }),
        cardFields: z
          .array(z.string())
          .default([...DEFAULT_CARD_FIELDS])
          .meta({ description: 'Field registry keys shown on cards, in order.' }),
        showEmptyGroups: z.boolean().default(true),
      })
      .default({ groupBy: 'status', cardFields: [], showEmptyGroups: true }),
    density: z.enum(['compact', 'comfortable']).default('comfortable'),
  })
  .meta({ id: 'ViewConfig' });
export type ViewConfig = z.infer<typeof ViewConfigSchema>;
export type ViewConfigInput = z.input<typeof ViewConfigSchema>;

/** Full default config (parsing `{}` would leave nested arrays empty because the parent default wins). */
export function defaultViewConfig(layout: 'list' | 'board'): ViewConfig {
  return ViewConfigSchema.parse({
    sort:
      layout === 'board' ? [{ field: 'rank', dir: 'asc' }] : [{ field: 'updatedAt', dir: 'desc' }],
    // Lists read best grouped by workflow stage, like the board.
    list: layout === 'list' ? { groupBy: 'status' } : {},
    board: {},
  });
}

/**
 * Upgrades any stored config to the current version.
 *
 * - 1 (or none) → 2: a view still showing exactly the version 1 default columns (or card fields) gets the type, after status
 *   (or the key), as if it had been created today. One the user changed keeps their choice. The version moves to 2
 *   either way, so removing the type afterwards sticks.
 */
export function migrateViewConfig(raw: unknown): ViewConfig {
  const value = (raw ?? {}) as Record<string, unknown>;
  const config = ViewConfigSchema.parse({ list: {}, board: {}, ...value, version: 2 });
  if (value.version !== 2) {
    const columns = config.list.columns;
    if (
      columns.every((c) => c.width === undefined) &&
      sameFields(
        columns.map((c) => c.field),
        LEGACY_LIST_COLUMNS,
      )
    )
      config.list.columns = DEFAULT_LIST_COLUMNS.map((field) => ({ field }));
    if (sameFields(config.board.cardFields, LEGACY_CARD_FIELDS))
      config.board.cardFields = [...DEFAULT_CARD_FIELDS];
  }
  return config;
}

export const ViewLayoutSchema = z.enum(['list', 'board']);

export const ViewSchema = z
  .object({
    id: z.string(),
    projectId: z.string(),
    ownerId: z
      .string()
      .nullable()
      .meta({ description: 'Null for views shared with the whole project.' }),
    name: z.string(),
    layout: ViewLayoutSchema,
    config: ViewConfigSchema,
    position: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'View' });
export type View = z.infer<typeof ViewSchema>;

export const CreateViewInputSchema = z
  .object({
    name: z.string().min(1).max(100),
    layout: ViewLayoutSchema,
    config: ViewConfigSchema.optional(),
    shared: z
      .boolean()
      .default(false)
      .meta({ description: 'Share with the project instead of keeping it personal.' }),
  })
  .meta({ id: 'CreateViewInput' });
export type CreateViewInput = z.input<typeof CreateViewInputSchema>;

export const UpdateViewInputSchema = z
  .object({
    name: z.string().min(1).max(100),
    config: ViewConfigSchema,
    position: z.number().int().min(0),
  })
  .partial()
  .meta({ id: 'UpdateViewInput' });
export type UpdateViewInput = z.input<typeof UpdateViewInputSchema>;
