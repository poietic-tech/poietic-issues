<script lang="ts">
  import X from '@lucide/svelte/icons/x';
  import { isPlainClick } from '../links.ts';
  import { dismiss, type Toast, toasts } from '../toast.svelte.ts';

  function act(t: Toast) {
    t.action?.run();
    dismiss(t.id);
  }
</script>

<div
  class="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-80 flex-col gap-2"
  aria-live="polite"
>
  {#each toasts as t (t.id)}
    <div
      role="status"
      data-testid="toast"
      class="pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2 text-sm shadow-lg
        {t.kind === 'error' ? 'border-danger/40 bg-bg text-danger' : 'border-border bg-bg text-fg'}"
    >
      <span class="min-w-0 flex-1 break-words">
        {t.message}
        {#if t.action?.href}
          <a
            href={t.action.href}
            class="font-medium text-accent hover:underline"
            data-testid="toast-link"
            onclick={(event) => {
              if (!isPlainClick(event)) return;
              event.preventDefault();
              act(t);
            }}>{t.action.label}</a
          >
        {/if}
      </span>
      {#if t.action && !t.action.href}
        <button class="font-medium text-accent hover:underline" onclick={() => act(t)}
          >{t.action.label}</button
        >
      {/if}
      <button
        class="text-fg-subtle hover:text-fg"
        aria-label="Dismiss"
        onclick={() => dismiss(t.id)}><X size={14} /></button
      >
    </div>
  {/each}
</div>
