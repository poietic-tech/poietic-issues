/** Medium: new issues start mid-range rather than unprioritised. */
export const DEFAULT_PRIORITY = 3;

/** The type a new issue starts with: the project's Task type, if it has one. */
export function defaultTypeId(types: readonly { id: string; name: string }[]): string | null {
  return types.find((t) => t.name.trim().toLowerCase() === 'task')?.id ?? null;
}

/** The repository a new issue starts with: the project's first (usually only) repository. */
export function defaultRepo(repos: readonly { fullName: string }[]): string | null {
  return repos[0]?.fullName ?? null;
}
