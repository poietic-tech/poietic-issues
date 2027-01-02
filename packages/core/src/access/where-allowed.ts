import { type Filter, foldFilter } from '@poietic-tech/access';
import { type RawBuilder, sql } from '@poietic-tech/issues-db';
import { list } from '../sql-conditions.ts';

type Bool = RawBuilder<boolean>;

const ALWAYS = sql<boolean>`1 = 1`;
const NEVER = sql<boolean>`1 = 0`;

/**
 * A filter as a condition for a query. Every fact that the action has needs a column, whether or not today's rules
 * use it, because rules can change while the tracker runs. One that is missing throws.
 */
export function whereAllowed(
  filter: Filter,
  columns: {
    /** The column with the id of the project that the row is in, as in `'i.project_id'`. */
    project: string;
    people?: Record<string, string>;
    /** Each fact as a condition that is true or false, never null. */
    flags?: Record<string, RawBuilder<boolean>>;
  },
): RawBuilder<boolean> {
  return foldFilter<Bool>(filter, {
    always: ALWAYS,
    never: NEVER,
    all: (of) => (of.length ? sql<boolean>`(${sql.join(of, sql` and `)})` : ALWAYS),
    any: (of) => (of.length ? sql<boolean>`(${sql.join(of, sql` or `)})` : NEVER),
    in: (ids) => isOneOf(columns.project, ids),
    fact: (name, is) => {
      const flag = columnOf(columns.flags, name);
      return is ? sql<boolean>`(${flag})` : sql<boolean>`not (${flag})`;
    },
    person: (name, oneOf) => isOneOf(columnOf(columns.people, name), oneOf),
  });
}

const isOneOf = (column: string, ids: string[]): Bool =>
  ids.length ? sql<boolean>`${sql.ref(column)} in (${list(ids)})` : NEVER;

function columnOf<T>(columns: Record<string, T> | undefined, name: string): T {
  if (!columns || !Object.hasOwn(columns, name))
    throw new Error(`A filter asks about "${name}", and this query has no column for it`);
  return columns[name]!;
}
