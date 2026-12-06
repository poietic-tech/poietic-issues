<script lang="ts" module>
  export interface PickerItem {
    value: string;
    label: string;
    keywords?: string[];
  }
</script>

<script lang="ts" generics="T extends PickerItem">
  import Check from '@lucide/svelte/icons/check';
  import Plus from '@lucide/svelte/icons/plus';
  import { Command, Popover, computeCommandScore } from 'bits-ui';
  import { PRIMARY, focusPrimary } from '../focus.ts';
  import { createOptionFirst } from '../labels.ts';
  import type { Snippet } from 'svelte';

  /**
   * Searchable single/multi-select popover (keyboard friendly). The trigger is supplied by the caller;
   * `item` renders an option (defaults to its label). `readonly` shows just the trigger's content, as text. `title`
   * (the field and its value) is the trigger's hover text and completes its accessible name. With `oncreate`, search
   * text that names no item (trimmed, case-insensitive) offers a first option, `createText(text)`, that hands the text
   * to `oncreate` (labels pickers create a label from it, #97).
   */
  let {
    items,
    selected,
    multiple = false,
    placeholder = 'Search…',
    onselect,
    trigger,
    item,
    triggerClass = '',
    triggerLabel,
    title,
    testid,
    readonly = false,
    oncreate,
    createText = (text) => `Create “${text}”`,
  }: {
    items: T[];
    selected: string[];
    multiple?: boolean;
    placeholder?: string;
    onselect: (value: string) => void;
    trigger: Snippet;
    item?: Snippet<[T]>;
    triggerClass?: string;
    triggerLabel: string;
    /** Hover text for the trigger: the field and its value (`Priority: High`). */
    title?: string;
    testid?: string;
    readonly?: boolean;
    /** Offered when the search text names no item; multi-select pickers stay open afterwards. */
    oncreate?: (text: string) => unknown;
    createText?: (text: string) => string;
  } = $props();

  const CREATE_VALUE = '__picker-create__';
  // The create option ranks first, so Enter creates even when the text also partly matches items.
  const createFirst = createOptionFirst(CREATE_VALUE, computeCommandScore);
  let open = $state(false);
  let content = $state<HTMLElement | null>(null);
  let search = $state('');
  let creating = $state(false);
  $effect(() => {
    if (!open) search = '';
  });
  const createName = $derived.by(() => {
    const text = search.trim();
    if (!oncreate || !text) return '';
    const key = text.toLowerCase();
    return items.some((it) => it.label.trim().toLowerCase() === key) ? '' : text;
  });

  async function create() {
    const text = createName;
    if (!text || creating || !oncreate) return;
    creating = true;
    try {
      await oncreate(text);
    } finally {
      creating = false;
    }
    search = '';
    if (!multiple) open = false;
  }
</script>

{#if readonly}
  <span
    class="inline-flex min-w-0 items-center gap-1.5 px-1.5 py-1 {triggerClass}"
    {title}
    data-testid={testid}
    data-readonly="true">{@render trigger()}</span
  >
{:else}
  <Popover.Root bind:open>
    <Popover.Trigger
      class="inline-flex min-w-0 items-center gap-1.5 rounded px-1.5 py-1 text-left hover:bg-bg-hover {triggerClass}"
      aria-label={title ? `${triggerLabel} (${title})` : triggerLabel}
      {title}
      data-testid={testid}
    >
      {@render trigger()}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content
        bind:ref={content}
        onOpenAutoFocus={focusPrimary(() => content)}
        sideOffset={4}
        align="start"
        class="z-50 w-60 overflow-hidden rounded-lg border border-border bg-bg shadow-lg"
      >
        <Command.Root filter={createFirst}>
          <Command.Input
            {...PRIMARY}
            bind:value={search}
            {placeholder}
            class="w-full border-b border-border bg-transparent px-3 py-2 text-sm outline-none placeholder:text-fg-subtle"
          />
          <Command.List class="max-h-64 overflow-y-auto p-1">
            <!-- The create option comes first, so it is the one highlighted and Enter creates (#97). -->
            {#if createName}
              <Command.Item
                value={CREATE_VALUE}
                forceMount
                disabled={creating}
                onSelect={create}
                data-testid={testid ? `${testid}-create` : undefined}
                class="flex cursor-default items-center gap-2 rounded px-2 py-1.5 text-sm data-disabled:opacity-60 data-selected:bg-bg-hover"
              >
                <Plus size={14} class="shrink-0 text-fg-subtle" /><span class="truncate"
                  >{createText(createName)}</span
                >
              </Command.Item>
            {:else}
              <Command.Empty class="px-2 py-3 text-center text-xs text-fg-subtle"
                >No matches</Command.Empty
              >
            {/if}
            {#each items as it (it.value)}
              <Command.Item
                value={it.value}
                keywords={[it.label, ...(it.keywords ?? [])]}
                onSelect={() => {
                  onselect(it.value);
                  if (!multiple) open = false;
                }}
                class="flex cursor-default items-center gap-2 rounded px-2 py-1.5 text-sm data-selected:bg-bg-hover"
              >
                {#if item}{@render item(it)}{:else}<span class="truncate">{it.label}</span>{/if}
                {#if selected.includes(it.value)}<Check
                    size={14}
                    class="ml-auto shrink-0 text-accent"
                  />{/if}
              </Command.Item>
            {/each}
          </Command.List>
        </Command.Root>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
{/if}
