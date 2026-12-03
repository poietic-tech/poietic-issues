/**
 * Hover text (native `title` tooltips) for keys and value icons, so every place that shows a project key, an issue
 * key or a field's icon explains it the same way.
 */

/** What a project tooltip needs; a project the viewer can't see (or not loaded yet) is `undefined`. */
export interface ProjectInfo {
  name: string;
  description: string;
}

/** A description longer than this is cut, so a tooltip stays a glance. */
const MAX_DESCRIPTION = 280;

function clip(text: string): string {
  const t = text.trim();
  return t.length > MAX_DESCRIPTION ? `${t.slice(0, MAX_DESCRIPTION - 1).trimEnd()}…` : t;
}

/** A project key (`ENG`): the project's name, then its description. Unknown projects show the key itself. */
export function projectTooltip(key: string, project: ProjectInfo | undefined): string {
  if (!project) return key;
  const description = clip(project.description);
  return description ? `${project.name}\n${description}` : project.name;
}

/** An issue key (`ENG-42`): its project's name, then the issue's title (when known). */
export function issueKeyTooltip(
  key: string,
  title: string | undefined,
  project: ProjectInfo | undefined,
): string {
  const name = project?.name ?? key.split('-')[0]!;
  return title ? `${name}\n${title}` : name;
}

/** A value shown as an icon (or next to one): `Priority: High`. */
export function fieldTooltip(field: string, value: string | number): string {
  return `${field}: ${value}`;
}

/** Issue keys (`ENG-42`) in free text, for wrapping them in tooltips. */
const ISSUE_KEY = /\b([A-Z][A-Z0-9]*-\d+)\b/g;

/** Splits text into plain runs and the given issue keys (any others stay plain text). */
export function keySegments(
  text: string,
  keys: readonly string[],
): { text: string; key?: string }[] {
  const out: { text: string; key?: string }[] = [];
  let last = 0;
  for (const m of text.matchAll(ISSUE_KEY)) {
    if (!keys.includes(m[1]!)) continue;
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ text: m[1]!, key: m[1]! });
    last = m.index + m[1]!.length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}
