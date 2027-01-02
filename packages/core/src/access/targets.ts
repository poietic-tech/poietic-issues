import type { Question } from '@poietic-tech/access';
import type { Database, Kysely, Tx } from '@poietic-tech/issues-db';
import { isIdOf } from '@poietic-tech/issues-schema';
import type { ServiceContext } from '../context.ts';
import { DomainError, notFound } from '../errors.ts';
import { guardedWrite } from './guarded-write.ts';
import { type IssuesAction, requireAction } from './permissions.ts';

/** What an error calls something: its kind, and the ref that the caller gave. Never the project around it. */
export interface Named {
  kind: string;
  ref: string;
}

/** One thing that an action can be asked about, and how it is found. */
export interface Target<R> extends Named {
  find(db: Kysely<Database>): Promise<R | undefined>;
  /** What the decision needs to know of it, and nothing else: `guardedWrite` decides again when this changes. */
  question(row: R): Question;
}

/** The facts of something live, by the type that an action is about. */
const LIVE: Record<string, Question> = {
  project: {},
  issue: { deleted: false },
  comment: { author: null, removed: false, 'issue.deleted': false },
  attachment: { uploader: null, on_removed_comment: false, 'issue.deleted': false },
  saved_view: { owner: null, shared: true },
};

/** No project has this id. */
const NOWHERE = 'prj_none';

/**
 * The project to ask about when nothing has the ref: the ref itself, which is no project's id. One that can't be asked
 * about is replaced: an empty one, one that no database takes, and a project's id where something else is looked for,
 * which would answer for that project.
 */
function nowhere({ kind, ref }: Named): string {
  const askable = ref !== '' && !ref.includes('\0');
  return askable && (kind === 'Project' || !isIdOf('project', ref)) ? ref : NOWHERE;
}

/**
 * `requireAction` about something that may not be there. What isn't there is asked about like something live, and only
 * then is it NOT_FOUND. So the caller learns no more about it than about something hidden, and when nobody can answer,
 * it fails in the same way.
 */
export async function requireOn(
  ctx: ServiceContext,
  action: IssuesAction,
  found: Question | null,
  what: Named,
): Promise<void> {
  const q = found ?? { ...LIVE[action.split('.')[0]!]!, in: nowhere(what) };
  await requireAction(ctx, action, q, what);
  if (!found) throw notFound(what.kind, what.ref);
}

const REFUSALS = ['NOT_FOUND', 'FORBIDDEN', 'UNAUTHENTICATED'];

/** What was decided about one of several things: null if it's allowed, or the error to throw. */
export type Verdict = DomainError | null;

/**
 * `requireOn`, for a write that names several things. It reports what is wrong in the order in which it gets to them,
 * and some of that only shows in the transaction, so there it throws the verdict when it gets to this one.
 */
export async function verdictOn(
  ctx: ServiceContext,
  action: IssuesAction,
  found: Question | null,
  what: Named,
): Promise<Verdict> {
  try {
    await requireOn(ctx, action, found, what);
    return null;
  } catch (error) {
    if (error instanceof DomainError && REFUSALS.includes(error.code)) return error;
    throw error;
  }
}

/** The facts of a target, or null if it isn't there. */
export async function factsOf<R>(
  db: Kysely<Database>,
  target: Target<R>,
): Promise<Question | null> {
  const row = await target.find(db);
  return row === undefined ? null : target.question(row);
}

/**
 * The row of a target that was allowed, in the transaction that writes to it. It was there when the transaction read the
 * facts again, and `withWriteTx` lets one writer in at a time, so the error is only a safeguard.
 */
export async function rowOf<R>(db: Kysely<Database>, target: Target<R>): Promise<R> {
  const row = await target.find(db);
  if (row === undefined) throw notFound(target.kind, target.ref);
  return row;
}

/** Finds something to read, if the caller may. */
export async function findFor<R>(
  ctx: ServiceContext,
  db: Kysely<Database>,
  action: IssuesAction,
  target: Target<R>,
): Promise<R> {
  const row = await target.find(db);
  await requireOn(ctx, action, row === undefined ? null : target.question(row), target);
  return row!; // `requireOn` throws without one
}

/** `guardedWrite` to one target. `write` gets it as it is in the transaction. */
export async function writeTo<R, T>(
  ctx: ServiceContext,
  /** Several are asked in this order. */
  actions: IssuesAction | readonly IssuesAction[],
  target: Target<R>,
  write: (tx: Tx, row: R) => Promise<T>,
): Promise<T> {
  return guardedWrite(ctx, {
    facts: (db) => factsOf(db, target),
    async decide(found) {
      for (const action of typeof actions === 'string' ? [actions] : actions)
        await requireOn(ctx, action, found, target);
    },
    write: async (tx) => write(tx, await rowOf(tx, target)),
  });
}
