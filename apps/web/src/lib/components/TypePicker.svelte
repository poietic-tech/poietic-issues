<script lang="ts">
  import { useQueryClient } from '@tanstack/svelte-query';
  import type { Issue, IssueType } from '../api.ts';
  import { editIssue } from '../issues.ts';
  import { fieldTooltip } from '../tooltips.ts';
  import Picker from './Picker.svelte';
  import TypeBadge from './TypeBadge.svelte';

  /**
   * Picks an issue's type from its project's list, or none. Read-only, it is plain text. Without `showLabel` (board
   * cards) the type is just its colored dot, named on hover; no type is a hollow dot.
   */
  let {
    issue,
    types,
    readonly = false,
    showLabel = true,
  }: { issue: Issue; types: IssueType[]; readonly?: boolean; showLabel?: boolean } = $props();
  const qc = useQueryClient();
  const tip = $derived(fieldTooltip('Type', issue.type?.name ?? 'None'));
  const NONE = '__none__';
  const items = $derived([
    { value: NONE, label: 'No type', color: 'transparent' },
    ...types.map((t) => ({ value: t.id, label: t.name, color: t.color })),
  ]);

  function select(value: string) {
    const type = types.find((t) => t.id === value) ?? null;
    if ((type?.id ?? null) === issue.typeId) return;
    void editIssue(
      qc,
      issue,
      { type: type?.id ?? null },
      {
        typeId: type?.id ?? null,
        type: type ? { id: type.id, name: type.name, color: type.color } : null,
      },
    );
  }
</script>

{#snippet none()}
  {#if showLabel}
    <span class="truncate text-fg-subtle">{readonly ? 'No type' : 'Set type'}</span>
  {:else}
    <span
      class="size-2 shrink-0 rounded-full border border-fg-subtle"
      role="img"
      aria-label={tip}
      title={tip}
    ></span>
  {/if}
{/snippet}

{#if readonly}
  {#if issue.type}
    <span class={showLabel ? 'px-1.5' : ''}
      ><TypeBadge name={issue.type.name} color={issue.type.color} {showLabel} /></span
    >
  {:else}
    <span class={showLabel ? 'px-1.5' : ''}>{@render none()}</span>
  {/if}
{:else}
  <Picker
    {items}
    selected={[issue.typeId ?? NONE]}
    onselect={select}
    triggerLabel="Change type"
    title={tip}
    testid="type-picker"
  >
    {#snippet trigger()}
      {#if issue.type}
        <TypeBadge name={issue.type.name} color={issue.type.color} {showLabel} />
      {:else}
        {@render none()}
      {/if}
    {/snippet}
    {#snippet item(it)}
      <TypeBadge name={it.label} color={it.color} />
    {/snippet}
  </Picker>
{/if}
