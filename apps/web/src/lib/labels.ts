import { PALETTE } from './palette.ts';

/** How label names compare when looking for an existing one: trimmed, case-insensitive. */
export const labelKey = (name: string) => name.trim().toLowerCase();

/** The label named `name` (trimmed, case-insensitive), if there is one. */
export function findLabelByName<L extends { name: string }>(
  labels: readonly L[],
  name: string,
): L | undefined {
  const key = labelKey(name);
  return key ? labels.find((l) => labelKey(l.name) === key) : undefined;
}

/** The palette's colourful swatches: new labels skip the greys and the near-black. */
const LABEL_COLORS = PALETTE.filter((c) => !['#6b7280', '#78716c', '#0f172a'].includes(c));

function hash(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return h;
}

/**
 * A colour for a label created on the fly (from a labels picker): one of the palette's colours no other label of the
 * project uses yet, else any of them, chosen from the name so the same name gets the same colour.
 */
export function pickLabelColor(name: string, existing: readonly { color: string }[]): string {
  const used = new Set(existing.map((l) => l.color.toLowerCase()));
  const unused = LABEL_COLORS.filter((c) => !used.has(c));
  const pool = unused.length ? unused : LABEL_COLORS;
  return pool[hash(labelKey(name)) % pool.length]!;
}

type CommandFilter = (value: string, search: string, keywords?: string[]) => number;

/**
 * A command filter that ranks the "create" option above every match (#97). The pickers render it first so it is the
 * item highlighted by default and Enter creates; this keeps it first if the list is ever sorted by score, and keeps it
 * a valid (non-zero) item whatever the search. The arrow keys still reach the partial matches below. Every other item
 * keeps the base score.
 */
export function createOptionFirst(createValue: string, base: CommandFilter): CommandFilter {
  return (value, search, keywords) =>
    value === createValue ? Number.MAX_SAFE_INTEGER : base(value, search, keywords);
}
