<script lang="ts">
  import { Dialog } from 'bits-ui';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import X from '@lucide/svelte/icons/x';
  import { ui } from '../ui.svelte.ts';

  /** An image full size over the page, scaled down to fit the window. Escape, the close button or a click outside closes it. */
  const image = $derived(ui.image);
</script>

<Dialog.Root
  open={!!image}
  onOpenChange={(open) => {
    if (!open) ui.image = null;
  }}
>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-50 bg-black/70" />
    <Dialog.Content
      class="fixed inset-0 z-50 flex flex-col items-center justify-center gap-2 p-4 outline-none sm:p-8"
      data-testid="image-viewer"
      onclick={(e) => {
        if (e.target === e.currentTarget) ui.image = null;
      }}
    >
      {#if image}
        <div class="flex w-full max-w-full items-center gap-2 text-sm text-white">
          <Dialog.Title class="min-w-0 truncate">{image.alt || 'Image'}</Dialog.Title>
          <a
            href={image.src}
            target="_blank"
            rel="noopener"
            class="ml-auto inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 hover:bg-white/15"
            ><ExternalLink size={14} /> Open original</a
          >
          <Dialog.Close class="shrink-0 rounded p-1 hover:bg-white/15" aria-label="Close"
            ><X size={16} /></Dialog.Close
          >
        </div>
        <img
          src={image.src}
          alt={image.alt}
          class="min-h-0 max-w-full flex-1 rounded object-contain"
          data-testid="image-viewer-image"
        />
      {/if}
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
