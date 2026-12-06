<script lang="ts">
  import { FieldRegistry } from '@poietic-tech/issues-schema';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import ArrowUpDown from '@lucide/svelte/icons/arrow-up-down';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import CircleUser from '@lucide/svelte/icons/circle-user';
  import SignalHigh from '@lucide/svelte/icons/signal-high';
  import Plus from '@lucide/svelte/icons/plus';
  import { MediaQuery } from 'svelte/reactivity';
  import type { SortSpec } from '@poietic-tech/issues-schema';
  import type { Issue } from '../api.ts';
  import {
    clampColumnWidth,
    COLUMN_MAX,
    COLUMN_MIN,
    COLUMN_STEP,
    columnSortDir,
    isSortableColumn,
    loadColumnWidths,
    nextColumnSort,
    saveColumnWidths,
  } from '../columns.ts';
  import { groupIssues } from '../grouping.ts';
  import type { ProjectData } from '../project-data.svelte.ts';
  import { openCreateIssue } from '../ui.svelte.ts';
  import { isSelected, selection, setOrder, toggleSelected } from '../selection.svelte.ts';
  import type { ViewConfig } from '../views.ts';
  import FieldValue from './FieldValue.svelte';
  import GroupHeader from './GroupHeader.svelte';
  import StatusPicker from './StatusPicker.svelte';

  /**
   * Issue list with configurable columns (field registry keys) and optional grouping. Every row and the
   * header share one CSS grid template, so columns line up regardless of their content. With `onsort`, clicking
   * a header the server can sort by sorts by it; every column but the title is resized by its header's edge next to
   * the title. The title takes up the slack, so a column right of it widens leftward: its handle sits on its left edge
   * and moves with the pointer.
   */
  let {
    issues,
    config,
    project,
    onopen,
    onsort,
    active,
  }: {
    issues: Issue[];
    config: ViewConfig;
    project: ProjectData;
    onopen: (key: string) => void;
    onsort?: (sort: SortSpec[]) => void;
    active?: string;
  } = $props();

  /** Column widths per field; anything unlisted (custom fields) gets the default. */
  const WIDTH: Record<string, string> = {
    key: '4.5rem',
    status: '8.5rem',
    type: '7rem',
    priority: '2rem',
    assignee: '2rem',
    creator: '2rem',
    labels: '11rem',
    estimate: '3rem',
    dueDate: '5.5rem',
    commentCount: '3rem',
    childCount: '3rem',
    parent: '5rem',
    createdAt: '5.5rem',
    updatedAt: '5.5rem',
    completedAt: '5.5rem',
  };
  /** On phones only these columns stay (status moves in front of the title as an icon). */
  const PHONE = new Set(['priority', 'assignee']);
  /** Icon-only columns: their header label is for screen readers. */
  const ICON = new Set(['priority', 'assignee', 'creator']);

  const narrow = new MediaQuery('max-width: 639px');
  const registry = $derived(new FieldRegistry(project.customFields));
  const groups = $derived(groupIssues(issues, config.list.groupBy, project, false));
  const showKey = $derived(config.list.columns.some((c) => c.field === 'key'));
  const allColumns = $derived(
    config.list.columns
      .map((c) => c.field)
      .filter((f) => f !== 'title' && f !== 'key')
      // Grouped by status or type, every group heading already says it.
      .filter((f) => !((f === 'status' || f === 'type') && config.list.groupBy === f)),
  );
  const columns = $derived(narrow.current ? allColumns.filter((f) => PHONE.has(f)) : allColumns);
  // Dragged widths (px) override the defaults on wider screens, where the header shows.
  let widths = $state(loadColumnWidths());
  let resizing = $state<string | null>(null);
  const width = (field: string) =>
    !narrow.current && widths[field] ? `${widths[field]}px` : (WIDTH[field] ?? '7rem');
  const template = $derived(
    [
      narrow.current ? null : '1rem',
      narrow.current ? '1.5rem' : showKey ? width('key') : null,
      'minmax(0, 1fr)',
      ...columns.map(width),
    ]
      .filter(Boolean)
      .join(' '),
  );
  let collapsed = $state<Record<string, boolean>>({});
  const dense = $derived(config.density === 'compact');

  // j/k and shift-click ranges follow the rows on screen (collapsed groups excluded).
  $effect(() => {
    setOrder(groups.filter((g) => !collapsed[g.id]).flatMap((g) => g.issues.map((i) => i.key)));
  });
  const selecting = $derived(selection.selected.length > 0);

  function setWidth(field: string, next: number | undefined, save = false) {
    const clamped = next === undefined ? undefined : clampColumnWidth(next);
    const { [field]: _old, ...rest } = widths;
    widths = clamped === undefined ? rest : { ...rest, [field]: clamped };
    if (save) saveColumnWidths(widths);
  }
  /** Columns after the flexible title grow leftward, so their handle is on the left and dragging left widens them. */
  const growsLeft = (field: string) => field !== 'key';
  function startResize(e: PointerEvent, field: string) {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    const cell = handle.parentElement;
    if (!cell) return;
    handle.setPointerCapture(e.pointerId);
    // Relative to where the drag began, so grabbing anywhere on the handle doesn't make the column jump.
    const startWidth = cell.getBoundingClientRect().width;
    const startX = e.clientX;
    resizing = field;
    const sign = growsLeft(field) ? -1 : 1;
    const move = (ev: PointerEvent) => setWidth(field, startWidth + sign * (ev.clientX - startX));
    const end = () => {
      resizing = null;
      saveColumnWidths(widths);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }
  function resizeByKey(e: KeyboardEvent, field: string) {
    const cell = (e.currentTarget as HTMLElement).parentElement;
    const now = widths[field] ?? cell?.getBoundingClientRect().width ?? COLUMN_MIN;
    // The arrows move the divider, so they mirror for a handle on the left edge.
    const wider = growsLeft(field) ? 'ArrowLeft' : 'ArrowRight';
    const narrower = growsLeft(field) ? 'ArrowRight' : 'ArrowLeft';
    const next =
      e.key === wider
        ? now + COLUMN_STEP
        : e.key === narrower
          ? now - COLUMN_STEP
          : e.key === 'Home'
            ? COLUMN_MIN
            : e.key === 'End'
              ? COLUMN_MAX
              : null;
    if (next === null) return;
    e.preventDefault();
    setWidth(field, next, true);
  }

  /**
   * A click anywhere on a row opens it, unless it landed on one of the row's own controls.
   * ⌘/Ctrl-click toggles selection, shift-click selects a range.
   */
  function onrowclick(event: MouseEvent, key: string) {
    if ((event.target as HTMLElement).closest('button, a, input, [role="combobox"]')) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || selecting) {
      toggleSelected(key, event.shiftKey);
      return;
    }
    selection.focused = key;
    onopen(key);
  }
</script>

{#snippet columnIcon(field: string)}
  {#if field === 'priority'}<SignalHigh
      size={12}
      class="shrink-0"
      aria-hidden="true"
    />{:else}<CircleUser size={12} class="shrink-0" aria-hidden="true" />{/if}
{/snippet}

{#snippet header(field: string, label: string)}
  {@const icon = ICON.has(field)}
  {@const dir = columnSortDir(config.sort, field)}
  <div class="relative flex min-w-0 items-center" data-testid="column-header" data-column={field}>
    {#if onsort && isSortableColumn(field)}
      <button
        class="group/sort flex min-w-0 flex-1 items-center gap-1 rounded-sm text-left hover:text-fg {dir
          ? 'text-fg'
          : ''}"
        title="Sort by {label}"
        aria-label="{label}{dir ? `, sorted ${dir === 'asc' ? 'ascending' : 'descending'}` : ''}"
        data-sort={dir ?? undefined}
        onclick={() => onsort(nextColumnSort(config.sort, field))}
      >
        {#if icon}{@render columnIcon(field)}{:else}<span class="truncate">{label}</span>{/if}
        {#if dir === 'asc'}<ArrowUp size={12} class="shrink-0" />{:else if dir === 'desc'}<ArrowDown
            size={12}
            class="shrink-0"
          />{:else}<ArrowUpDown
            size={12}
            class="shrink-0 opacity-40 group-hover/sort:opacity-100 group-focus-visible/sort:opacity-100"
          />{/if}
      </button>
    {:else if icon}<span class="flex items-center" title={label}
        >{@render columnIcon(field)}<span class="sr-only">{label}</span></span
      >{:else}<span class="truncate">{label}</span>{/if}
    {#if field !== 'title'}
      <!-- A focusable separator is the ARIA window-splitter pattern, which Svelte's a11y rules don't know. -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex -->
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize {label} column"
        aria-valuenow={widths[field]}
        aria-valuemin={COLUMN_MIN}
        aria-valuemax={COLUMN_MAX}
        tabindex="0"
        title="Drag to resize; double-click to reset"
        class="absolute -inset-y-1.5 {growsLeft(field)
          ? '-left-2.5'
          : '-right-2.5'} z-10 w-2 cursor-col-resize touch-none outline-none after:absolute after:inset-y-1 after:left-1/2 after:w-px after:-translate-x-1/2 after:bg-fg-subtle/40 after:transition-colors hover:after:w-0.5 hover:after:bg-accent focus-visible:after:bg-accent data-[resizing]:after:bg-accent"
        data-resizing={resizing === field || undefined}
        data-testid="column-resize"
        onpointerdown={(e) => startResize(e, field)}
        onkeydown={(e) => resizeByKey(e, field)}
        ondblclick={() => setWidth(field, undefined, true)}
      ></div>
    {/if}
  </div>
{/snippet}

<div
  class="min-h-0 flex-1 overflow-y-auto"
  class:select-none={resizing}
  class:cursor-col-resize={resizing}
  data-testid="issue-list"
>
  <div
    class="sticky top-0 z-20 grid items-center gap-3 border-b border-border bg-bg px-4 py-1.5 text-xs font-medium text-fg-muted max-sm:hidden"
    style:grid-template-columns={template}
    data-testid="list-header"
  >
    <span></span>
    {#if showKey}{@render header('key', 'ID')}{/if}
    {@render header('title', 'Title')}
    {#each columns as field (field)}
      {@render header(field, registry.get(field)?.label ?? field)}
    {/each}
  </div>

  {#each groups as group (group.id)}
    {#if config.list.groupBy}
      <div
        class="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-bg-subtle px-4 py-1.5 text-sm sm:top-[29px]"
        data-testid="list-group"
        data-group={group.label}
      >
        <button
          class="flex items-center gap-2"
          aria-expanded={!collapsed[group.id]}
          onclick={() => (collapsed[group.id] = !collapsed[group.id])}
        >
          <ChevronDown
            size={14}
            class="text-fg-subtle transition-transform {collapsed[group.id] ? '-rotate-90' : ''}"
          />
          <GroupHeader spec={group.header} />
          <span class="text-xs text-fg-subtle">{group.issues.length}</span>
        </button>
        {#if config.list.groupBy === 'status' && project.canWrite}
          <button
            class="ml-auto rounded p-0.5 text-fg-subtle hover:bg-bg-hover hover:text-fg"
            aria-label="New issue in {group.label}"
            onclick={() => openCreateIssue(project.key, { status: group.id })}
            ><Plus size={14} /></button
          >
        {/if}
      </div>
    {/if}
    {#if !collapsed[group.id]}
      <ul>
        {#each group.issues as issue (issue.id)}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
          <li
            class="group grid cursor-pointer items-center gap-3 border-b border-border px-4 hover:bg-bg-subtle {dense
              ? 'py-1'
              : 'py-2'} {active === issue.key || isSelected(issue.key)
              ? 'bg-accent-subtle hover:bg-accent-subtle'
              : ''} {selection.focused === issue.key ? 'ring-1 ring-accent/60 ring-inset' : ''}"
            style:grid-template-columns={template}
            data-testid="issue-row"
            data-key={issue.key}
            data-focused={selection.focused === issue.key}
            data-selected={isSelected(issue.key)}
            onclick={(e) => onrowclick(e, issue.key)}
          >
            {#if !narrow.current}
              <input
                type="checkbox"
                class="size-3.5 accent-accent {selecting || isSelected(issue.key)
                  ? ''
                  : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}"
                checked={isSelected(issue.key)}
                aria-label="Select {issue.key}"
                data-testid="row-select"
                onclick={(e) => {
                  e.preventDefault();
                  toggleSelected(issue.key, e.shiftKey);
                }}
              />
            {/if}
            {#if narrow.current}
              <span class="flex items-center"
                ><StatusPicker
                  {issue}
                  statuses={project.statuses}
                  showLabel={false}
                  readonly={!project.canWrite}
                /></span
              >
            {:else if showKey}
              <FieldValue {issue} field="key" {project} />
            {/if}
            <button
              class="min-w-0 truncate text-left {narrow.current ? '' : 'font-medium'}"
              onclick={() => onopen(issue.key)}>{issue.title}</button
            >
            {#each columns as field (field)}
              <span
                class="flex min-w-0 items-center overflow-hidden {(field === 'assignee' &&
                  !issue.assigneeId) ||
                (field === 'priority' && issue.priority === 0) ||
                (field === 'type' && !issue.typeId)
                  ? 'opacity-40 transition-opacity group-hover:opacity-100 focus-within:opacity-100'
                  : ''}"
                data-field={field}
              >
                <FieldValue
                  {issue}
                  {field}
                  {project}
                  compact={field !== 'status' && field !== 'type'}
                  nowrap
                />
              </span>
            {/each}
          </li>
        {/each}
      </ul>
    {/if}
  {/each}
</div>
