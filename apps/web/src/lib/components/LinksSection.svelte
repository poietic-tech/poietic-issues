<script lang="ts">
  import Select from './Select.svelte';
  import { btn } from '../styles.ts';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import Link2 from '@lucide/svelte/icons/link-2';
  import X from '@lucide/svelte/icons/x';
  import { api, call, errorMessage, type Issue } from '../api.ts';
  import { focusOnMount } from '../focus.ts';
  import { projectKeyOf } from '../issues.ts';
  import { issueTip } from '../project-directory.svelte.ts';
  import { fieldTooltip } from '../tooltips.ts';
  import { canWrite as writes, fetchers, keys } from '../queries.ts';
  import { toast } from '../toast.svelte.ts';
  import StatusIcon from './StatusIcon.svelte';

  let {
    issue,
    onopen,
    canWrite,
  }: { issue: Issue; onopen: (key: string) => void; canWrite: boolean } = $props();
  const qc = useQueryClient();
  const links = createQuery(() => ({
    queryKey: keys.links(issue.key),
    queryFn: () => fetchers.links(issue.key),
  }));
  const projects = createQuery(() => ({ queryKey: keys.projects, queryFn: fetchers.projects }));
  /**
   * Removing a link needs write on either end (the core rule). The other end's level comes from the projects list,
   * by its key prefix; unknown means no button. Cosmetic: the server decides.
   */
  const canRemove = (otherKey: string) =>
    canWrite || writes(projects.data?.find((p) => p.key === projectKeyOf(otherKey))?.myAccess);

  const RELATIONS = [
    { value: 'blocks', label: 'blocks', type: 'blocks', direction: 'outward' },
    { value: 'blocked-by', label: 'is blocked by', type: 'blocks', direction: 'inward' },
    { value: 'relates', label: 'relates to', type: 'relates', direction: 'outward' },
    { value: 'duplicates', label: 'duplicates', type: 'duplicates', direction: 'outward' },
    { value: 'duplicated-by', label: 'is duplicated by', type: 'duplicates', direction: 'inward' },
  ] as const;

  let adding = $state(false);
  let relation = $state<(typeof RELATIONS)[number]['value']>('blocks');
  let target = $state('');
  let busy = $state(false);

  const grouped = $derived(
    Object.entries(
      (links.data ?? []).reduce<Record<string, typeof links.data & object>>((acc, l) => {
        (acc[l.label] ??= []).push(l);
        return acc;
      }, {}),
    ),
  );

  function refresh(otherKey?: string) {
    void qc.invalidateQueries({ queryKey: keys.links(issue.key) });
    if (otherKey) void qc.invalidateQueries({ queryKey: keys.links(otherKey) });
    void qc.invalidateQueries({ queryKey: keys.activity(issue.key) });
  }

  async function add(event: SubmitEvent) {
    event.preventDefault();
    const rel = RELATIONS.find((r) => r.value === relation)!;
    busy = true;
    try {
      await call(
        api.POST('/issues/{issue}/links', {
          params: { path: { issue: issue.key } },
          body: { type: rel.type, target: target.trim(), direction: rel.direction },
        }),
      );
      refresh(target.trim().toUpperCase());
      target = '';
      adding = false;
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      busy = false;
    }
  }

  async function remove(id: string, otherKey: string) {
    try {
      await call(api.DELETE('/links/{id}', { params: { path: { id } } }));
      refresh(otherKey);
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  }
</script>

<section data-testid="links">
  <div class="mb-2 flex items-center">
    <h3 class="text-sm font-semibold">Links</h3>
    {#if canWrite}
      <button
        class="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-bg-hover"
        onclick={() => (adding = !adding)}
        data-testid="add-link"><Link2 size={12} /> Link issue</button
      >
    {/if}
  </div>
  {#if adding && canWrite}
    <form onsubmit={add} class="mb-2 flex items-center gap-2 text-sm">
      <span class="font-mono text-xs text-fg-subtle" title={issueTip(issue.key, issue.title)}
        >{issue.key}</span
      >
      <Select
        size="sm"
        label="Relation"
        value={relation}
        items={RELATIONS.map((r) => ({ value: r.value, label: r.label }))}
        onchange={(v) => (relation = v as typeof relation)}
      />
      <!-- The target issue is the value to enter; the relation keeps its default unless changed (ADR 0044). -->
      <input
        {@attach focusOnMount}
        bind:value={target}
        placeholder="ENG-7"
        aria-label="Target issue"
        data-testid="link-target"
        class="w-28 rounded-md border border-border bg-bg px-2 py-1 font-mono text-xs uppercase outline-none focus:border-accent"
      />
      <button type="submit" disabled={!target.trim() || busy} class={btn.primarySm}>Link</button>
    </form>
  {/if}
  {#each grouped as [label, items] (label)}
    <p class="mt-2 mb-1 text-xs text-fg-subtle">{label}</p>
    <ul class="divide-y divide-border rounded-md border border-border">
      {#each items as l (l.id)}
        <li class="group flex items-center gap-2 px-2 py-1.5 text-sm">
          <button
            class="flex min-w-0 flex-1 items-center gap-2 text-left"
            onclick={() => onopen(l.issue.key)}
          >
            <StatusIcon
              category={l.issue.status.category}
              color={l.issue.status.color}
              label={fieldTooltip('Status', l.issue.status.name)}
            />
            <span
              class="font-mono text-xs text-fg-subtle"
              title={issueTip(l.issue.key, l.issue.title)}>{l.issue.key}</span
            >
            <span class="truncate">{l.issue.title}</span>
          </button>
          {#if canRemove(l.issue.key)}
            <button
              class="rounded p-0.5 text-fg-subtle opacity-0 group-hover:opacity-100 hover:text-danger focus:opacity-100"
              aria-label="Remove link"
              onclick={() => remove(l.id, l.issue.key)}><X size={13} /></button
            >
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    {#if links.data && !adding}
      <p class="text-sm text-fg-subtle">No linked issues.</p>
    {/if}
  {/each}
</section>
