/** Medium: new issues start mid-range rather than unprioritised. */
export const DEFAULT_PRIORITY = 3;

/**
 * The type a new issue starts with: the project's default type (ADR 0040) while it is still one of its types,
 * otherwise the project's Task type, if it has one.
 */
export function defaultTypeId(
  types: readonly { id: string; name: string }[],
  projectDefault: string | null = null,
): string | null {
  if (projectDefault && types.some((t) => t.id === projectDefault)) return projectDefault;
  return types.find((t) => t.name.trim().toLowerCase() === 'task')?.id ?? null;
}

/** The repository a new issue starts with: the project's first (usually only) repository. */
export function defaultRepo(repos: readonly { fullName: string }[]): string | null {
  return repos[0]?.fullName ?? null;
}

/** The item named `name` (case-insensitively, as the server matches names), if any. */
export function byName<T extends { name: string }>(
  items: readonly T[],
  name: string | undefined,
): T | undefined {
  if (name === undefined) return undefined;
  const wanted = name.trim().toLowerCase();
  return items.find((i) => i.name.trim().toLowerCase() === wanted);
}

/** The projects a new issue can go to: active ones the caller may write to, in their order. */
export function creatableProjects<
  T extends { archivedAt: string | null; myAccess: 'read' | 'write' | 'manage' },
>(projects: readonly T[]): T[] {
  return projects.filter((p) => !p.archivedAt && p.myAccess !== 'read');
}
