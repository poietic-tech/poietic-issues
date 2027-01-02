import { type Database, type Kysely, type Tx, withWriteTx } from '@poietic-tech/issues-db';
import type { ServiceContext } from '../context.ts';
import { DomainError } from '../errors.ts';

const TRIES = 3;

/** What JSON keeps as it is. A `Set`, a `Map` or a `Date` isn't, and two of them would look the same. */
type Json<F> = { [K in keyof F]: F[K] extends (...args: never[]) => unknown ? never : Json<F[K]> };

type Result<F, T> = { done: true; value: T } | { done: false; now: F };

/**
 * Decides before the write transaction, because a decision may take a network call (ADR 0003). The transaction then
 * reads the same facts again. If they are no longer those that were decided on, it writes nothing and the decision is
 * made again, on what is there now.
 */
export async function guardedWrite<F extends Json<F>, T>(
  ctx: ServiceContext,
  steps: {
    /**
     * Ids, states and owners that the decision needs. Never a whole row, or any edit starts it over. They are compared
     * as JSON, so they are plain JSON, and a list needs an order.
     */
    facts(db: Kysely<Database>): Promise<F>;
    /** Asks `ctx.permissions`. Writes nothing. */
    decide(facts: F): Promise<void>;
    write(tx: Tx, facts: F): Promise<T>;
  },
): Promise<T> {
  let facts: F = await steps.facts(ctx.db.kysely);
  for (let tries = 0; tries < TRIES; tries++) {
    const decidedOn = JSON.stringify(facts);
    await steps.decide(facts);
    const result = await withWriteTx(ctx.db, async (tx): Promise<Result<F, T>> => {
      const now = await steps.facts(tx);
      return JSON.stringify(now) === decidedOn
        ? { done: true, value: await steps.write(tx, now) }
        : { done: false, now };
    });
    if (result.done) return result.value;
    facts = result.now;
  }
  throw new DomainError(
    'CONFLICT',
    'This kept changing while your access was being checked. Try again',
    undefined,
    { retry: true },
  );
}
