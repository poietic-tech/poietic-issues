import type { QueryClient } from '@tanstack/svelte-query';
import { api, ApiError, call, errorMessage, type Label } from './api.ts';
import { findLabelByName, pickLabelColor } from './labels.ts';
import { fetchers, keys } from './queries.ts';
import { toast } from './toast.svelte.ts';

/**
 * Creates a label in `project` from a labels picker's search text (#97), with a colour from the palette, and adds it to
 * the project's cached labels so every picker and filter sees it at once. If the name is taken (another tab or person
 * created it meanwhile), resolves to that label instead. On any other failure shows an error toast and resolves to
 * undefined. Needs write access to the project, as the API does.
 */
export async function createLabelNamed(
  qc: QueryClient,
  project: string,
  name: string,
  existing: readonly Label[],
): Promise<Label | undefined> {
  const trimmed = name.trim();
  const known = findLabelByName(existing, trimmed);
  if (known) return known;
  try {
    const label = await call(
      api.POST('/projects/{project}/labels', {
        params: { path: { project } },
        body: { name: trimmed, color: pickLabelColor(trimmed, existing) },
      }),
    );
    qc.setQueryData<Label[]>(keys.labels(project), (old) =>
      old && !old.some((l) => l.id === label.id)
        ? [...old, label].sort((a, b) => a.name.localeCompare(b.name))
        : old,
    );
    void qc.invalidateQueries({ queryKey: keys.labels(project) });
    return label;
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      const fresh = await qc
        .fetchQuery({
          queryKey: keys.labels(project),
          queryFn: () => fetchers.labels(project),
          staleTime: 0,
        })
        .catch(() => [] as Label[]);
      const match = findLabelByName(fresh, trimmed);
      if (match) return match;
    }
    toast(`Couldn't create the label “${trimmed}”: ${errorMessage(error)}`, 'error');
    return undefined;
  }
}
