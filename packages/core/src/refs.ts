import type { Kysely, Database, Selectable } from '@poietic-tech/issues-db';
import { type IssuesAction, isIdOf, parseIssueKey } from '@poietic-tech/issues-schema';
import { findFor, type Target } from './access/targets.ts';
import type { ServiceContext } from './context.ts';
import { notFound, validationError, withUnknownHandle } from './errors.ts';

type Exec = Kysely<Database>;
type ProjectRow = Selectable<Database['projects']>;
type IssueRow = Selectable<Database['issues']>;

/** Resolves a project by id (`prj_…`) or key (`ENG`, case-insensitive). */
export async function findProject(db: Exec, ref: string): Promise<ProjectRow | undefined> {
  const q = db.selectFrom('projects').selectAll();
  return isIdOf('project', ref)
    ? q.where('id', '=', ref).executeTakeFirst()
    : q.where('key', '=', ref.trim().toUpperCase()).executeTakeFirst();
}

/** A project, for a question about it or a write in it. */
export const aProject = (ref: string): Target<ProjectRow> => ({
  kind: 'Project',
  ref,
  find: (db) => findProject(db, ref),
  question: (row) => ({ in: row.id }),
});

/** Finds a project to read, if the caller may. One that they can't see is NOT_FOUND (ADR 0021). */
export const findProjectFor = (
  ctx: ServiceContext,
  db: Exec,
  ref: string,
  action: IssuesAction,
): Promise<ProjectRow> => findFor(ctx, db, action, aProject(ref));

/** Resolves an issue by id (`iss_…`) or key (`ENG-42`). Includes soft-deleted issues. */
export async function findIssue(db: Exec, ref: string): Promise<IssueRow | undefined> {
  if (isIdOf('issue', ref))
    return db.selectFrom('issues').selectAll().where('id', '=', ref).executeTakeFirst();
  const key = parseIssueKey(ref);
  if (!key) return undefined;
  return db
    .selectFrom('issues')
    .innerJoin('projects', 'projects.id', 'issues.project_id')
    .selectAll('issues')
    .where('projects.key', '=', key.projectKey)
    .where('issues.number', '=', key.number)
    .executeTakeFirst();
}

/** An issue, live or in the trash, for a question about it or a write to it. */
export const anIssue = (ref: string): Target<IssueRow> => ({
  kind: 'Issue',
  ref,
  find: (db) => findIssue(db, ref),
  question: (row) => ({ in: row.project_id, deleted: row.deleted_at !== null }),
});

/** Finds an issue to read, if the caller may. One in the trash is NOT_FOUND for those who can't restore it. */
export const findIssueFor = (
  ctx: ServiceContext,
  db: Exec,
  ref: string,
  action: IssuesAction,
): Promise<IssueRow> => findFor(ctx, db, action, anIssue(ref));

/**
 * Resolves a user by id (`usr_…`), handle (`ada` or `@ada`, case-insensitive) or `me`.
 */
export async function findUser(
  ctx: Pick<ServiceContext, 'actor'>,
  db: Exec,
  ref: string,
): Promise<Selectable<Database['users']> | undefined> {
  const trimmed = ref.trim();
  const q = db.selectFrom('users').selectAll();
  if (trimmed === 'me' || trimmed === '@me')
    return q.where('id', '=', ctx.actor.id).executeTakeFirst();
  if (isIdOf('user', trimmed) || trimmed === 'usr_system')
    return q.where('id', '=', trimmed).executeTakeFirst();
  return q.where('handle', '=', userHandleRef(trimmed)!).executeTakeFirst();
}

/** The handle a user reference names (`ada`, `@Ada` → `ada`), or null for `me` and ids. */
export function userHandleRef(ref: string): string | null {
  const trimmed = ref.trim();
  if (trimmed === 'me' || trimmed === '@me' || trimmed === 'usr_system' || isIdOf('user', trimmed))
    return null;
  return trimmed.replace(/^@/, '').toLowerCase();
}

export async function getUserRow(ctx: Pick<ServiceContext, 'actor'>, db: Exec, ref: string) {
  const row = await findUser(ctx, db, ref);
  if (!row) {
    const handle = userHandleRef(ref);
    throw handle ? withUnknownHandle(notFound('User', ref), handle) : notFound('User', ref);
  }
  return row;
}

/** Resolves a status of a project by id or name (case-insensitive). */
export async function findStatus(db: Exec, projectId: string, ref: string) {
  const q = db.selectFrom('statuses').selectAll().where('project_id', '=', projectId);
  if (isIdOf('status', ref)) return q.where('id', '=', ref).executeTakeFirst();
  const rows = await q.execute();
  const needle = ref.trim().toLowerCase();
  return rows.find((s) => s.name.toLowerCase() === needle);
}

export async function getStatusRow(db: Exec, projectId: string, ref: string) {
  const row = await findStatus(db, projectId, ref);
  if (!row) throw notFound('Status', ref);
  return row;
}

/** Resolves an issue type of a project by id or name (case-insensitive). */
export async function findIssueType(db: Exec, projectId: string, ref: string) {
  const q = db.selectFrom('issue_types').selectAll().where('project_id', '=', projectId);
  if (isIdOf('issueType', ref)) return q.where('id', '=', ref).executeTakeFirst();
  const needle = ref.trim().toLowerCase();
  return (await q.execute()).find((t) => t.name.toLowerCase() === needle);
}

export async function getIssueTypeRow(db: Exec, projectId: string, ref: string) {
  const row = await findIssueType(db, projectId, ref);
  if (!row) throw notFound('IssueType', ref);
  return row;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

/**
 * `owner/name`, or any github.com URL under the repository, reduced to owner and name. The scheme and host
 * match in any case (`HTTPS://GitHub.com/…`); owner and name keep the case they were given.
 */
export function parseRepoRef(input: string): { owner: string; name: string } {
  const trimmed = input
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '');
  const urlForm = trimmed.toLowerCase().startsWith('github.com/');
  // A host-like first segment (a dot with something on both sides, then a slash) that is not github.com.
  // String operations, not /^[^/]+\.[^/]+\//, which backtracks quadratically on long runs of dots.
  const slash = trimmed.indexOf('/');
  if (slash > 0 && trimmed.slice(1, slash - 1).includes('.') && !urlForm)
    throw validationError(`Not a GitHub repository: "${input}"`);
  const path = urlForm ? trimmed.slice('github.com/'.length).split(/[?#]/)[0]! : trimmed;
  const [owner, rawName, ...rest] = path.split('/');
  const name = rawName?.replace(/\.git$/, '');
  if (!owner || !name || !OWNER.test(owner) || !NAME.test(name) || (!urlForm && rest.length))
    throw validationError(
      `Not a GitHub repository: "${input}" (expected owner/name or a github.com URL)`,
    );
  return { owner, name };
}
