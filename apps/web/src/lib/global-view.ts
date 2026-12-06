import {
  defaultViewConfig,
  type FilterCondition,
  type StatusCategory,
  type ViewConfig,
} from '@poietic-tech/issues-schema';
import type { Issue } from './api.ts';
import type { IssueListQuery } from './queries.ts';

/**
 * The global view (`/issues`): issues across every project the viewer can read. Its state lives in the URL query
 * so a view can be shared: `state` (open by default), `q`, `assignee`, `priority`, `project`, `not` (the filters
 * among those three that exclude instead) and `group`.
 */

/** Which issues by status category: open is everything not done or canceled. */
export type Scope = 'open' | 'closed' | 'all';
export const SCOPES: { value: Scope; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'closed', label: 'Closed' },
  { value: 'all', label: 'All' },
];
const CATEGORIES: Record<Exclude<Scope, 'all'>, StatusCategory[]> = {
  open: ['backlog', 'unstarted', 'started'],
  closed: ['completed', 'canceled'],
};

/**
 * Statuses differ by project, so the global view groups only by fields every project shares. Types differ too, but
 * share names (Feature, Bug, Task to start with), so it groups them by name.
 */
export type GlobalGroupBy = 'project' | 'type' | 'priority' | 'assignee' | 'none';
export const GROUPS: { value: GlobalGroupBy; label: string }[] = [
  { value: 'project', label: 'Project' },
  { value: 'type', label: 'Type' },
  { value: 'priority', label: 'Priority' },
  { value: 'assignee', label: 'Assignee' },
  { value: 'none', label: 'No grouping' },
];

export interface GlobalViewState {
  scope: Scope;
  text: string;
  /** User ids, or null for "no assignee". */
  assignees: (string | null)[];
  priorities: number[];
  /** Project keys; empty is every project. */
  projects: string[];
  groupBy: GlobalGroupBy;
  /** Quick filters that are "is not any of" rather than "is any of". */
  negated: NegatableFilter[];
}

export type NegatableFilter = 'assignee' | 'priority' | 'project';
const NEGATABLE: NegatableFilter[] = ['assignee', 'priority', 'project'];

const NONE = 'none';
const list = (value: string | null) => (value ? value.split(',').filter(Boolean) : []);

export function parseGlobalState(params: URLSearchParams): GlobalViewState {
  const scope = params.get('state');
  const group = params.get('group');
  return {
    scope: SCOPES.some((s) => s.value === scope) ? (scope as Scope) : 'open',
    text: params.get('q')?.trim() ?? '',
    assignees: list(params.get('assignee')).map((a) => (a === NONE ? null : a)),
    priorities: list(params.get('priority'))
      .map(Number)
      .filter((p) => Number.isInteger(p) && p >= 0 && p <= 4),
    projects: list(params.get('project')).map((p) => p.toUpperCase()),
    groupBy: GROUPS.some((g) => g.value === group) ? (group as GlobalGroupBy) : 'project',
    negated: NEGATABLE.filter((f) => list(params.get('not')).includes(f)),
  };
}

/** The URL query for a state; defaults are left out, so the plain view is just `/issues`. */
export function globalStateParams(state: GlobalViewState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.scope !== 'open') params.set('state', state.scope);
  if (state.text.trim()) params.set('q', state.text.trim());
  if (state.assignees.length)
    params.set('assignee', state.assignees.map((a) => a ?? NONE).join(','));
  if (state.priorities.length) params.set('priority', state.priorities.join(','));
  if (state.projects.length) params.set('project', state.projects.join(','));
  const negated = NEGATABLE.filter(
    (f) => state.negated.includes(f) && valuesOf(state, f).length > 0,
  );
  if (negated.length) params.set('not', negated.join(','));
  if (state.groupBy !== 'project') params.set('group', state.groupBy);
  return params;
}

/**
 * The server query for a state. Projects are not a filter field, so they are applied to the result
 * ({@link inProjects}); everything else is filtered by the server, and by live updates with the same semantics.
 */
export function globalQuery(state: GlobalViewState): IssueListQuery {
  const conditions: FilterCondition[] = [];
  if (state.scope !== 'all')
    conditions.push({ field: 'statusCategory', op: 'in', value: CATEGORIES[state.scope] });
  if (state.text.trim())
    conditions.push({ field: 'text', op: 'contains', value: state.text.trim() });
  const op = (f: NegatableFilter) => (state.negated.includes(f) ? 'nin' : 'in');
  if (state.assignees.length)
    conditions.push({ field: 'assignee', op: op('assignee'), value: state.assignees });
  if (state.priorities.length)
    conditions.push({ field: 'priority', op: op('priority'), value: state.priorities });
  return { filter: { conditions }, sort: [{ field: 'updatedAt', dir: 'desc' }] };
}

/** An issue's project key: the prefix of its key (`ENG` of `ENG-42`). */
export const projectOf = (issue: Pick<Issue, 'key'>) => issue.key.split('-')[0]!;

/** Narrows issues to the chosen projects (by key), or with `negated` to the others; none chosen keeps them all. */
export function inProjects(issues: Issue[], projects: string[], negated = false): Issue[] {
  if (!projects.length) return issues;
  return issues.filter((i) => projects.includes(projectOf(i)) !== negated);
}

function valuesOf(state: GlobalViewState, filter: NegatableFilter): unknown[] {
  return { assignee: state.assignees, priority: state.priorities, project: state.projects }[filter];
}

/** The list layout: the key column carries each issue's project key. */
export function globalViewConfig(groupBy: GlobalGroupBy): ViewConfig {
  const config = defaultViewConfig('list');
  return {
    ...config,
    list: {
      columns: ['key', 'title', 'status', 'type', 'priority', 'assignee', 'updatedAt'].map(
        (field) => ({ field }),
      ),
      groupBy: groupBy === 'none' ? null : groupBy,
    },
  };
}
