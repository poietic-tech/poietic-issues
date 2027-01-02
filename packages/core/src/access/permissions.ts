import type { Filter, Outcome, Question } from '@poietic-tech/access';
import type { AppAction, IssuesAction, ProjectAction } from '@poietic-tech/issues-schema';
import type { ServiceContext } from '../context.ts';
import { DomainError, forbidden, notFound } from '../errors.ts';

export type { IssuesAction };

/**
 * Who may do what, for one caller. Facts about people, and the ids in a filter, are the tracker's own `usr_` ids.
 *
 * Never ask inside `withWriteTx`: an answer may take a network call, and on SQLite it would wait for ever for the
 * connection that the transaction holds. `guardedWrite` decides first and then writes.
 */
export interface Permissions {
  check(action: IssuesAction, q?: Question): Promise<Outcome>;
  can(action: IssuesAction, q?: Question): Promise<boolean>;
  /** The rows that the action is allowed on. Actions on the app itself have none: `check` those. */
  filter(action: IssuesAction): Promise<Filter>;
  /** `filter` for actions that are needed together. Their answers come from one reading, so that they agree. */
  filters<A extends IssuesAction>(actions: readonly A[]): Promise<Record<A, Filter>>;
  /** For a button only. */
  hint(action: IssuesAction, q?: Question): Promise<boolean>;
  /**
   * `hint` for many projects and actions at once: which of `actions` are allowed in each of `projectIds`. It costs the
   * same however many there are.
   */
  hints(
    actions: readonly ProjectAction[],
    projectIds: readonly string[],
  ): Promise<Map<string, Set<ProjectAction>>>;
  /** When an open stream has to ask again, in Unix seconds. Null: only when an event says so. */
  goodUntil(): Promise<number | null>;
}

/** What only an admin may do, or only somebody signed in, as the errors say it. */
const DOING: Partial<Record<IssuesAction, string>> = {
  'app.see_people': 'see users',
  'app.create_project': 'create projects',
  'app.manage_users': 'create users',
  'app.manage_webhooks': 'manage webhooks',
  'project.archive': 'archive projects',
  'issue.purge': 'permanently delete issues',
};

/** Throws unless the caller may do this. NOT_FOUND names `what`, never the project around it. */
export async function requireAction(
  ctx: ServiceContext,
  action: IssuesAction,
  q: Question | undefined,
  what: { kind: string; ref: string },
): Promise<void> {
  const outcome = await ctx.permissions.check(action, q);
  if (outcome === 'ok') return;
  if (outcome === 'not_found') throw notFound(what.kind, what.ref);
  if (outcome === 'unauthenticated')
    throw new DomainError('UNAUTHENTICATED', `Sign in to ${DOING[action] ?? 'make changes'}`);
  throw forbidden(await whyForbidden(ctx, action, q));
}

/** `requireAction` for the app itself, which is always there. */
export const requireAppAction = (ctx: ServiceContext, action: AppAction): Promise<void> =>
  requireAction(ctx, action, undefined, { kind: 'App', ref: 'issues' });

async function whyForbidden(
  ctx: ServiceContext,
  action: IssuesAction,
  q: Question | undefined,
): Promise<string | undefined> {
  const readOnly = 'You have read-only access to this project';
  // Whoever can't change anything in the project is told that, and not whose comment it is.
  const notYours = async (text: string) =>
    (await ctx.permissions.can('project.edit', { in: q?.in })) ? text : readOnly;
  switch (action) {
    case 'app.create_project':
    case 'app.manage_users':
    case 'app.manage_webhooks':
    case 'project.archive':
    case 'issue.purge':
      return `Only admins can ${DOING[action]}`;
    case 'project.moderate':
    case 'project.configure':
    case 'project.share':
    case 'saved_view.edit':
      return 'Only project managers can do this';
    case 'project.comment':
    case 'project.edit':
    case 'issue.edit':
      return readOnly;
    case 'comment.edit':
      return notYours('You can only change your own comments');
    case 'attachment.delete':
      return notYours('You can only delete your own attachments');
    case 'saved_view.delete_last_shared':
      return 'Cannot delete the last shared view of a project';
    case 'person.edit':
      return 'You can only edit your own profile';
    default:
      return undefined;
  }
}
