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
