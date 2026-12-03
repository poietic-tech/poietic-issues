<script lang="ts">
  import { fieldTooltip } from '../tooltips.ts';

  /** An issue type: a colored dot and its name. Without the name, the dot says `Type: Bug` on hover and to assistive tech. */
  let {
    name,
    color,
    showLabel = true,
  }: { name: string; color: string; showLabel?: boolean } = $props();
  const tip = $derived(fieldTooltip('Type', name));
</script>

<span class="inline-flex min-w-0 items-center gap-1.5" title={showLabel ? undefined : tip}>
  <span
    class="size-2 shrink-0 rounded-full"
    style:background-color={color}
    role={showLabel ? undefined : 'img'}
    aria-label={showLabel ? undefined : tip}
    aria-hidden={showLabel ? 'true' : undefined}
  ></span>
  {#if showLabel}<span class="truncate">{name}</span>{/if}
</span>
