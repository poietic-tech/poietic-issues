import { fromJson } from '@poietic-tech/issues-db';
import {
  CreateIssueInputSchema,
  inputSchema,
  UpdateIssueInputSchema,
} from '@poietic-tech/issues-schema';
import { atLeast, projectLevel } from '../access.ts';
import { isAnonymous, type ServiceContext } from '../context.ts';
import { getProjectRow } from '../refs.ts';
import { reposOf } from './repos.ts';

type JsonSchema = Record<string, unknown> & {
  properties?: Record<string, Record<string, unknown>>;
};

/** Moved to the schema package so the CLI's command tree can use it without core. */
export { inputSchema };

/**
 * JSON Schema (draft 2020-12) for creating and updating issues in a project, with the project's live values
 * filled in as enums: status names, issue type names, label names, linked repos, assignable user handles and custom field
 * definitions. Designed for agents: one call tells them every valid value. The project's default issue type
 * (ADR 0040) is `x-default-type`, a name or null, and when set also the `default` of the create schema's `type`.
 *
 * Assignable users are those who can write the project (its editors and managers, plus admins); `me` is offered
 * only when the caller can write too. Anonymous callers get no user handles at all (ADR 0021: signed-out visitors
 * see handles only where they are embedded in resources they can read).
 */
export async function issueInputJsonSchema(
  ctx: ServiceContext,
  projectRef: string,
): Promise<Record<string, unknown>> {
  const db = ctx.db.kysely;
  const project = await getProjectRow(ctx, db, projectRef, 'read');
  const anonymous = isAnonymous(ctx);
  const callerCanWrite = !anonymous && atLeast(await projectLevel(ctx, db, project), 'write');
  const [statuses, types, labels, users, fields, options, repos] = await Promise.all([
    db
      .selectFrom('statuses')
      .select(['name', 'category'])
      .where('project_id', '=', project.id)
      .orderBy('position')
      .execute(),
    db
      .selectFrom('issue_types')
      .select(['id', 'name'])
      .where('project_id', '=', project.id)
      .orderBy('position')
      .execute(),
    db
      .selectFrom('labels')
      .select('name')
      .where('project_id', '=', project.id)
      .where('archived_at', 'is', null)
      .orderBy('name')
      .execute(),
    anonymous
      ? Promise.resolve([])
      : db
          .selectFrom('users')
          .select(['handle', 'kind'])
          .where('kind', '!=', 'system')
          .where('deactivated_at', 'is', null)
          .where((eb) => {
            const writers = eb
              .selectFrom('project_members')
              .select('user_id')
              .where('project_id', '=', project.id)
              .where('role', 'in', ['editor', 'manager']);
            return eb.or([
              eb('role', '=', 'admin'),
              eb('id', 'in', writers),
              // An agent inheriting the project access of an active admin or writer (ADR 0046).
              eb.and([
                eb('kind', '=', 'agent'),
                eb('inherits_owner_access', '=', true),
                eb(
                  'owner_id',
                  'in',
                  eb
                    .selectFrom('users as o')
                    .select('o.id')
                    .where('o.deactivated_at', 'is', null)
                    .where((o) => o.or([o('o.role', '=', 'admin'), o('o.id', 'in', writers)])),
                ),
              ]),
            ]);
          })
          .orderBy('handle')
          .execute(),
    db
      .selectFrom('custom_fields')
      .selectAll()
      .where('project_id', '=', project.id)
      .where('archived_at', 'is', null)
      .orderBy('position')
      .execute(),
    db
      .selectFrom('custom_field_options as o')
      .innerJoin('custom_fields as f', 'f.id', 'o.field_id')
      .select(['o.field_id', 'o.value', 'o.label'])
      .where('f.project_id', '=', project.id)
      .where('o.archived_at', 'is', null)
      .orderBy('o.position')
      .execute(),
    reposOf(db, [project.id]).then((m) => m.get(project.id) ?? []),
  ]);
  const handles = users.map((u) => u.handle);
  // What a create that leaves out `type` gets (ADR 0040). The foreign key keeps it one of the project's types.
  const defaultType = types.find((t) => t.id === project.default_type_id)?.name ?? null;

  const customFieldProperties: Record<string, Record<string, unknown>> = {};
  for (const f of fields) {
    const values = options.filter((o) => o.field_id === f.id).map((o) => o.value);
    const description = [f.name, f.description].filter(Boolean).join(' — ');
    const typeSchema: Record<string, unknown> = (() => {
      switch (f.type) {
        case 'number':
          return { type: ['number', 'null'] };
        case 'boolean':
          return { type: ['boolean', 'null'] };
        case 'date':
          return { type: ['string', 'null'], format: 'date' };
        case 'url':
          return { type: ['string', 'null'], format: 'uri' };
        case 'select':
          return { enum: [...values, null] };
        case 'multi_select':
          return { type: 'array', items: { enum: values }, uniqueItems: true };
        case 'user':
          return {
            type: ['string', 'null'],
            description: 'User handle or id',
            ...(!anonymous && { examples: handles }),
          };
        default:
          return { type: ['string', 'null'] };
      }
    })();
    customFieldProperties[f.key] = {
      ...typeSchema,
      title: f.name,
      ...(description && { description }),
      'x-field-type': f.type,
      'x-config': fromJson(f.config, {}),
    };
  }

  const enrich = (schema: JsonSchema, mode: 'create' | 'update'): JsonSchema => {
    const props = schema.properties ?? {};
    if (props.status) props.status = { ...props.status, enum: statuses.map((s) => s.name) };
    if (props.type)
      props.type = {
        ...props.type,
        anyOf: [{ enum: types.map((t) => t.name) }, { type: 'null' }],
        // Leaving `type` out of an update keeps the issue's type, so only create has a default.
        ...(mode === 'create' && defaultType !== null && { default: defaultType }),
      };
    const labelEnum = { type: 'string', enum: labels.map((l) => l.name) };
    for (const key of ['labels', 'addLabels', 'removeLabels']) {
      if (props[key]) props[key] = { ...props[key], items: labelEnum };
    }
    if (props.assignee && !anonymous)
      props.assignee = {
        ...props.assignee,
        anyOf: [{ enum: [...(callerCanWrite ? ['me'] : []), ...handles] }, { type: 'null' }],
      };
    if (props.repo)
      props.repo = {
        ...props.repo,
        anyOf: [{ enum: repos.map((r) => r.fullName) }, { type: 'null' }],
      };
    if (props.customFields)
      props.customFields = {
        type: 'object',
        additionalProperties: false,
        properties: customFieldProperties,
      };
    return schema;
  };

  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: `Issue input for project ${project.key}`,
    'x-project': { id: project.id, key: project.key, name: project.name },
    'x-statuses': statuses,
    'x-default-type': defaultType,
    create: enrich(inputSchema(CreateIssueInputSchema), 'create'),
    update: enrich(inputSchema(UpdateIssueInputSchema), 'update'),
  };
}
