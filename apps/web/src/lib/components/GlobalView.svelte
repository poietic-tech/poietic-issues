<script lang="ts">
  import { page } from '$app/state';
  import { createQuery } from '@tanstack/svelte-query';
  import Inbox from '@lucide/svelte/icons/inbox';
  import Search from '@lucide/svelte/icons/search';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import type { Issue } from '../api.ts';
  import { PRIORITY_LABELS, PRIORITY_ORDER } from '../format.ts';
  import {
    globalQuery,
    globalStateParams,
    globalViewConfig,
    GROUPS,
    inProjects,
    parseGlobalState,
    SCOPES,
    type GlobalViewState,
    type NegatableFilter,
  } from '../global-view.ts';
  import { closePeek, current, navigate, openPeek } from '../nav.ts';
  import { loadPeekWidth, PEEK_GUTTER, PEEK_MIN } from '../peek-width.ts';
  import type { ProjectData } from '../project-data.svelte.ts';
  import { projectTip } from '../project-directory.svelte.ts';
  import { fetchers, isSignedIn, keys } from '../queries.ts';
  import { clearSelection } from '../selection.svelte.ts';
  import { btn } from '../styles.ts';
  import { ui } from '../ui.svelte.ts';
  import Avatar from './Avatar.svelte';
  import EmptyState from './EmptyState.svelte';
  import FilterChip from './FilterChip.svelte';
  import IssueDetail from './IssueDetail.svelte';
  import IssueList from './IssueList.svelte';
  import PriorityIcon from './PriorityIcon.svelte';
  import Select from './Select.svelte';

  /**
   * Issues across every project the viewer can read (signed out: public projects), open ones by default. The
   * state is in the URL (see `global-view.ts`). Rows are read-only, since statuses and fields differ by project;
   * the peek panel edits an issue with its own project's access.
   */

  const me = createQuery(() => ({ queryKey: keys.me, queryFn: fetchers.me, staleTime: 300_000 }));
  const signedIn = $derived(isSignedIn(me.data));
  const projects = createQuery(() => ({ queryKey: keys.projects, queryFn: fetchers.projects }));
  const users = createQuery(() => ({
    queryKey: keys.users,
    queryFn: fetchers.users,
    staleTime: 60_000,
    enabled: signedIn,
  }));

  const state = $derived(parseGlobalState(current().params));
  const query = $derived(globalQuery(state));
  const issues = createQuery(() => ({
    queryKey: keys.allIssueList(query),
    queryFn: () => fetchers.allIssues(query),
  }));
  const shown = $derived(
    issues.data
      ? inProjects(issues.data, state.projects, state.negated.includes('project'))
      : undefined,
  );
  const config = $derived(globalViewConfig(state.groupBy));
  const filtered = $derived(
    state.text !== '' ||
      state.assignees.length > 0 ||
      state.priorities.length > 0 ||
      state.projects.length > 0,
  );

  function update(patch: Partial<GlobalViewState>) {
    const query = globalStateParams({ ...state, ...patch }).toString();
    void navigate(query ? `/issues?${query}` : '/issues', {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

  /** Read-only stand-in for a project's reference data: what the list and grouping read across projects. */
  const data: ProjectData = {
    key: '',
    statuses: [],
    issueTypes: [],
    labels: [],
    get users() {
      return users.data ?? [];
    },
    repos: [],
    defaultTypeId: null,
    views: [],
    customFields: [],
    loaded: true,
    access: undefined,
    canWrite: false,
    canManage: false,
    get signedIn() {
      return signedIn;
    },
    notFound: false,
    error: null,
    retry: () => undefined,
  };

  type Person = Issue['creator'];
  /** People the assignee filter offers: the directory, plus assignees seen in the issues (signed out, the only source). */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a memo filled while deriving `people`, never read reactively
  const seen = new Map<string, Person>();
  const people = $derived.by(() => {
    for (const u of users.data ?? []) seen.set(u.id, u);
    for (const i of issues.data ?? []) if (i.assignee) seen.set(i.assignee.id, i.assignee);
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  });

  function negate(filter: NegatableFilter) {
    update({ negated: toggled(state.negated, filter) });
  }

  function toggled<T>(values: T[], value: T): T[] {
    return values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
  }

  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  function onsearch(event: Event) {
    const text = (event.target as HTMLInputElement).value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => update({ text: text.trim() }), 250);
  }

  // Shortcuts and the command menu open issues in the peek panel here too.
  const peek = $derived(page.state.peek);
  function open(key: string) {
    openPeek(key);
  }
  $effect(() => {
    ui.opener = open;
    clearSelection();
    return () => {
      if (ui.opener === open) ui.opener = null;
    };
  });
  const peekWidth = loadPeekWidth();

  const NONE = '__none__';
</script>

<div class="flex h-full min-h-0 flex-col" data-testid="global-view">
  <header
    class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-3 py-2 sm:px-4"
  >
    <h1 class="text-sm font-medium">All issues</h1>
    <div
      class="flex rounded-md border border-border p-0.5 text-xs"
      role="radiogroup"
      aria-label="Which issues"
      data-testid="global-scope"
    >
      {#each SCOPES as s (s.value)}
        <button
          role="radio"
          aria-checked={state.scope === s.value}
          class="rounded px-2 py-0.5 {state.scope === s.value
            ? 'bg-bg-hover font-medium text-fg'
            : 'text-fg-muted hover:text-fg'}"
          onclick={() => update({ scope: s.value })}>{s.label}</button
        >
      {/each}
    </div>
    <!-- Narrow screens: filters get their own scrolling row. -->
    <div
      class="order-last -mx-3 flex w-[calc(100%+1.5rem)] items-center gap-1.5 overflow-x-auto px-3 sm:order-none sm:mx-0 sm:w-auto sm:flex-wrap sm:overflow-visible sm:px-0"
      data-testid="filter-bar"
    >
      <label
        class="flex items-center gap-1.5 rounded-md border border-border bg-bg px-2 py-1 text-sm focus-within:border-border-strong"
      >
        <Search size={13} class="text-fg-subtle" />
        <input
          value={state.text}
          oninput={onsearch}
          placeholder="Search all projects…"
          aria-label="Search issues"
          data-testid="search"
          class="w-44 bg-transparent outline-none placeholder:text-fg-subtle"
        />
      </label>
      <FilterChip
        label="Project"
        plural="projects"
        items={(projects.data ?? []).map((p) => ({ value: p.key, label: p.name, p }))}
        values={state.projects}
        negated={state.negated.includes('project')}
        ontoggle={(v) => update({ projects: toggled(state.projects, v) })}
        onnegate={() => negate('project')}
        onclear={() => update({ projects: [] })}
        testid="filter-project"
      >
        {#snippet item(it)}<span
            class="inline-flex h-4 min-w-6 items-center justify-center rounded bg-bg-muted px-0.5 font-mono text-[10px] font-semibold"
            title={projectTip(it.p.key)}>{it.p.key}</span
          ><span class="truncate">{it.label}</span>{/snippet}
      </FilterChip>
      <FilterChip
        label="Assignee"
        plural="people"
        items={[
          { value: NONE, label: 'No assignee', u: null },
          ...people.map((u) => ({ value: u.id, label: u.name, keywords: [u.handle], u })),
        ]}
        values={state.assignees.map((a) => a ?? NONE)}
        negated={state.negated.includes('assignee')}
        ontoggle={(v) => update({ assignees: toggled(state.assignees, v === NONE ? null : v) })}
        onnegate={() => negate('assignee')}
        onclear={() => update({ assignees: [] })}
        testid="filter-assignee"
      >
        {#snippet item(it)}<Avatar user={it.u} size={16} /><span>{it.label}</span>{/snippet}
      </FilterChip>
      <FilterChip
        label="Priority"
        plural="priorities"
        items={PRIORITY_ORDER.map((p) => ({ value: String(p), label: PRIORITY_LABELS[p], p }))}
        values={state.priorities.map(String)}
        negated={state.negated.includes('priority')}
        ontoggle={(v) => update({ priorities: toggled(state.priorities, Number(v)) })}
        onnegate={() => negate('priority')}
        onclear={() => update({ priorities: [] })}
        testid="filter-priority"
      >
        {#snippet item(it)}<PriorityIcon priority={it.p} /><span>{it.label}</span>{/snippet}
      </FilterChip>
      {#if filtered}
        <button
          class="text-xs text-fg-subtle hover:text-fg"
          onclick={() =>
            update({ text: '', assignees: [], priorities: [], projects: [], negated: [] })}
          >Clear</button
        >
      {/if}
    </div>
    <div class="ml-auto flex items-center gap-2">
      <span class="text-xs text-fg-subtle" data-testid="issue-count"
        >{shown?.length ?? '…'} issues</span
      >
      <Select
        value={state.groupBy}
        items={GROUPS.map((g) => ({
          value: g.value,
          label: g.value === 'none' ? g.label : `By ${g.label.toLowerCase()}`,
        }))}
        onchange={(v) => update({ groupBy: v as GlobalViewState['groupBy'] })}
        label="Group by"
        size="sm"
        testid="global-group"
      />
    </div>
  </header>

  <div class="relative flex min-h-0 flex-1">
    {#if issues.isError}
      <EmptyState icon={TriangleAlert} tone="danger" title="Couldn’t load issues">
        {issues.error.message}
        {#snippet actions()}
          <button class={btn.secondary} onclick={() => issues.refetch()}>Try again</button>
        {/snippet}
      </EmptyState>
    {:else if !shown}
      <div class="flex-1 space-y-px" aria-busy="true" aria-label="Loading issues">
        {#each [70, 55, 80, 45, 65, 50] as width, i (i)}
          <div class="flex items-center gap-3 border-b border-border px-4 py-2.5">
            <div class="h-3 w-12 animate-pulse rounded bg-bg-muted"></div>
            <div class="h-3 animate-pulse rounded bg-bg-muted" style:width="{width}%"></div>
          </div>
        {/each}
      </div>
    {:else if shown.length === 0}
      <EmptyState
        icon={Inbox}
        title={filtered
          ? 'No issues match these filters'
          : state.scope === 'open'
            ? 'No open issues'
            : 'No issues'}
        testid="empty-list"
      >
        {filtered
          ? 'Try removing a filter.'
          : signedIn
            ? 'Nothing in the projects you can see.'
            : 'Nothing in the public projects. Sign in to see the projects you belong to.'}
      </EmptyState>
    {:else}
      <IssueList issues={shown} {config} project={data} onopen={open} active={peek} />
    {/if}

    {#if peek}
      <aside
        class="absolute inset-y-0 right-0 z-20 w-full border-border bg-bg shadow-xl sm:w-(--peek-width) sm:border-l"
        style:--peek-width="min({peekWidth}px, max({PEEK_MIN}px, 100% - {PEEK_GUTTER}px), 100%)"
        data-testid="peek-panel"
      >
        {#key peek}
          <IssueDetail issueKey={peek} onopen={open} onclose={closePeek} panel />
        {/key}
      </aside>
    {/if}
  </div>
</div>
