<script lang="ts">
  import { btn } from '../styles.ts';
  import { href } from '$lib/nav.ts';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { Dialog } from 'bits-ui';
  import GitBranch from '@lucide/svelte/icons/git-branch';
  import X from '@lucide/svelte/icons/x';
  import { formatActor } from '@poietic-tech/issues-schema';
  import { PRIMARY, focusPrimary } from '../focus.ts';
  import { PRIORITY_LABELS, PRIORITY_ORDER } from '../format.ts';
  import { createIssue } from '../issues.ts';
  import { isPlainClick } from '../links.ts';
  import { createLabelNamed } from '../label-actions.ts';
  import {
    byName,
    creatableProjects,
    DEFAULT_PRIORITY,
    defaultRepo,
    defaultTypeId,
  } from '../issue-defaults.ts';
  import { useProjectData } from '../project-data.svelte.ts';
  import { projectTip } from '../project-directory.svelte.ts';
  import { fetchers, keys } from '../queries.ts';
  import { toast } from '../toast.svelte.ts';
  import { fieldTooltip } from '../tooltips.ts';
  import { openIssue, ui } from '../ui.svelte.ts';
  import Avatar from './Avatar.svelte';
  import LabelChip from './LabelChip.svelte';
  import MarkdownEditor from './MarkdownEditor.svelte';
  import Picker from './Picker.svelte';
  import PriorityIcon from './PriorityIcon.svelte';
  import StatusIcon from './StatusIcon.svelte';
  import TypeBadge from './TypeBadge.svelte';

  const qc = useQueryClient();
  const project = useProjectData(() => ui.createIssue.project);
  const projects = createQuery(() => ({ queryKey: keys.projects, queryFn: fetchers.projects }));
  const targets = $derived(creatableProjects(projects.data ?? []));

  let title = $state('');
  let description = $state('');
  // Picks are kept by name, not id, so they carry over when the project changes (#88): a status, type, label or
  // repository the new project also has stays picked, and anything it lacks falls back to its default.
  // undefined until picked, so the defaults follow the project's data as it loads; null is "none" picked.
  let pickedStatusName = $state<string | undefined>(undefined);
  let pickedTypeName = $state<string | null | undefined>(undefined);
  let priority = $state(DEFAULT_PRIORITY);
  let assigneeId = $state<string | null>(null);
  let pickedRepo = $state<string | null | undefined>(undefined);
  let pickedLabelNames = $state<string[]>([]);
  let createMore = $state(false);
  /** The issue created last while "Create more" was on, linked in the footer until the next one (#106). */
  let created = $state<{ key: string; title: string } | null>(null);
  let busy = $state(false);
  let titleInput = $state<HTMLInputElement>();
  let content = $state<HTMLElement | null>(null);

  const status = $derived(
    byName(project.statuses, pickedStatusName) ??
      project.statuses.find(
        (s) => s.name === ui.createIssue.status || s.id === ui.createIssue.status,
      ) ??
      project.statuses.find((s) => s.category === 'unstarted') ??
      project.statuses[0],
  );
  const issueType = $derived(
    pickedTypeName === null
      ? null
      : (byName(project.issueTypes, pickedTypeName) ??
          project.issueTypes.find(
            (t) => t.id === defaultTypeId(project.issueTypes, project.defaultTypeId),
          ) ??
          null),
  );
  const repo = $derived(
    pickedRepo === null
      ? null
      : (project.repos.find((r) => r.fullName === pickedRepo)?.fullName ??
          defaultRepo(project.repos)),
  );
  const labels = $derived(
    project.labels.filter((l) => pickedLabelNames.includes(l.name.trim().toLowerCase())),
  );
  const labelIds = $derived(labels.map((l) => l.id));
  const assignee = $derived(project.users.find((u) => u.id === assigneeId) ?? null);

  // Hover text, as on the issue's own pickers (ADR 0041): `Priority: High`, and the project's name for its key.
  const tips = $derived({
    project: projectTip(ui.createIssue.project),
    status: fieldTooltip('Status', status?.name ?? 'None'),
    type: fieldTooltip('Type', issueType?.name ?? 'None'),
    priority: fieldTooltip('Priority', (priority && PRIORITY_LABELS[priority]) || 'None'),
    assignee: fieldTooltip(
      'Assignee',
      assignee
        ? formatActor({ ...assignee, name: `${assignee.name} (@${assignee.handle})` })
        : 'Unassigned',
    ),
  });

  /** Moves the draft to another project; a sub-issue stays with its parent's project. */
  function switchProject(key: string) {
    if (key === ui.createIssue.project || ui.createIssue.parent) return;
    // Carry the status shown now (perhaps a column's, given by id) over by name.
    pickedStatusName = status?.name;
    ui.createIssue.status = undefined;
    ui.createIssue.project = key;
    titleInput?.focus();
  }

  function toggleLabel(id: string) {
    const name = project.labels
      .find((l) => l.id === id)
      ?.name.trim()
      .toLowerCase();
    if (!name) return;
    pickedLabelNames = pickedLabelNames.includes(name)
      ? pickedLabelNames.filter((n) => n !== name)
      : [...pickedLabelNames, name];
  }

  /** Creates a label in the draft's project from the labels picker's search text (#97) and picks it. */
  async function createLabel(name: string) {
    const label = await createLabelNamed(qc, ui.createIssue.project, name, project.labels);
    const picked = label?.name.trim().toLowerCase();
    if (picked && !pickedLabelNames.includes(picked))
      pickedLabelNames = [...pickedLabelNames, picked];
  }

  function close() {
    ui.createIssue.open = false;
  }

  /**
   * Opens a created issue from its link (the footer's or the toast's): closes the dialog, then shows the issue as
   * the current view opens issues, in its peek panel where it has one, else on the issue page.
   */
  function openCreated(key: string) {
    close();
    openIssue(key);
  }

  /** A plain click on a created issue's link opens it in the app; a modified click is the browser's (a new tab). */
  function onCreatedClick(event: MouseEvent, key: string) {
    if (!isPlainClick(event)) return;
    event.preventDefault();
    openCreated(key);
  }

  async function submit(event?: Event) {
    event?.preventDefault();
    if (!title.trim() || busy || !project.loaded) return;
    busy = true;
    const issue = await createIssue(qc, ui.createIssue.project, {
      title: title.trim(),
      description,
      ...(status && { status: status.id }),
      // An explicit "No type" is sent as null; otherwise leaving it out lets the server apply its default.
      ...(issueType ? { type: issueType.id } : pickedTypeName === null && { type: null }),
      priority,
      assignee: assigneeId,
      labels: labelIds,
      ...(repo && { repo }),
      ...(ui.createIssue.parent && { parent: ui.createIssue.parent }),
    });
    busy = false;
    if (!issue) return;
    // The toast links the new issue in every case (#106); it may be clicked after the dialog has gone.
    toast(
      'Created',
      'success',
      {
        label: `${issue.key} ${issue.title}`,
        href: href(`/i/${issue.key}`),
        run: () => openCreated(issue.key),
      },
      8000,
    );
    if (createMore) {
      created = { key: issue.key, title: issue.title };
      title = '';
      description = '';
      titleInput?.focus();
    } else if (ui.createIssue.parent) {
      // A sub-issue: stay on its parent, whose sub-issues list now shows it; the toast links it.
      close();
    } else openCreated(issue.key);
  }
</script>

<Dialog.Root open={ui.createIssue.open} onOpenChange={(open) => !open && close()}>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-40 bg-black/30" />
    <Dialog.Content
      bind:ref={content}
      onOpenAutoFocus={focusPrimary(() => content)}
      class="fixed top-[12vh] left-1/2 z-50 w-[min(640px,92vw)] -translate-x-1/2 rounded-xl border border-border bg-bg shadow-2xl"
      data-testid="create-issue-dialog"
    >
      <form onsubmit={submit}>
        <div class="flex items-center gap-2 px-4 pt-3 text-xs text-fg-subtle">
          <Picker
            items={targets.map((p) => ({
              value: p.key,
              label: p.name,
              keywords: [p.key],
              key: p.key,
            }))}
            selected={[ui.createIssue.project]}
            onselect={switchProject}
            placeholder="Move to project…"
            triggerLabel="Project"
            title={tips.project}
            triggerClass="!px-0 !py-0"
            testid="create-project"
            readonly={!!ui.createIssue.parent}
          >
            {#snippet trigger()}<span class="rounded bg-bg-muted px-1.5 py-0.5 font-mono"
                >{ui.createIssue.project}</span
              >{/snippet}
            {#snippet item(it)}<span
                class="w-12 shrink-0 font-mono text-xs text-fg-muted"
                title={projectTip(it.key)}>{it.key}</span
              ><span class="truncate">{it.label}</span>{/snippet}
          </Picker>
          <span>›</span>
          <Dialog.Title class="font-medium text-fg-muted">
            {ui.createIssue.parent ? `New sub-issue of ${ui.createIssue.parent}` : 'New issue'}
          </Dialog.Title>
          <Dialog.Close class="ml-auto rounded p-1 hover:bg-bg-hover" aria-label="Close"
            ><X size={15} /></Dialog.Close
          >
        </div>
        <div class="px-4 pt-2">
          <input
            {...PRIMARY}
            bind:this={titleInput}
            bind:value={title}
            placeholder="Issue title"
            aria-label="Title"
            data-testid="create-title"
            class="w-full bg-transparent py-1 text-lg font-medium outline-none placeholder:text-fg-subtle"
          />
          <div class="mt-2">
            <MarkdownEditor
              bind:value={description}
              rows={5}
              placeholder="Add a description… (markdown)"
              onsubmit={submit}
            />
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-1 px-3 py-2 text-sm">
          <Picker
            items={project.statuses.map((s) => ({ value: s.id, label: s.name, s }))}
            selected={status ? [status.id] : []}
            onselect={(v) => (pickedStatusName = project.statuses.find((x) => x.id === v)?.name)}
            triggerLabel="Status"
            title={tips.status}
            triggerClass="border border-border"
            testid="create-status"
          >
            {#snippet trigger()}
              {#if status}<StatusIcon category={status.category} color={status.color} /><span
                  >{status.name}</span
                >{/if}
            {/snippet}
            {#snippet item(it)}<StatusIcon category={it.s.category} color={it.s.color} /><span
                >{it.label}</span
              >{/snippet}
          </Picker>
          {#if project.issueTypes.length}
            <Picker
              items={[
                { value: '', label: 'No type', color: 'transparent' },
                ...project.issueTypes.map((t) => ({ value: t.id, label: t.name, color: t.color })),
              ]}
              selected={[issueType?.id ?? '']}
              onselect={(v) =>
                (pickedTypeName = v ? project.issueTypes.find((t) => t.id === v)?.name : null)}
              triggerLabel="Type"
              title={tips.type}
              triggerClass="border border-border"
              testid="create-type"
            >
              {#snippet trigger()}
                {#if issueType}<TypeBadge
                    name={issueType.name}
                    color={issueType.color}
                  />{:else}<span class="text-fg-muted">Type</span>{/if}
              {/snippet}
              {#snippet item(it)}<TypeBadge name={it.label} color={it.color} />{/snippet}
            </Picker>
          {/if}
          <Picker
            items={PRIORITY_ORDER.map((p) => ({ value: String(p), label: PRIORITY_LABELS[p], p }))}
            selected={[String(priority)]}
            onselect={(v) => (priority = Number(v))}
            triggerLabel="Priority"
            title={tips.priority}
            triggerClass="border border-border"
            testid="create-priority"
          >
            {#snippet trigger()}<PriorityIcon {priority} /><span>{PRIORITY_LABELS[priority]}</span
              >{/snippet}
            {#snippet item(it)}<PriorityIcon priority={it.p} /><span>{it.label}</span>{/snippet}
          </Picker>
          <Picker
            items={[
              { value: '', label: 'No assignee', u: null },
              ...project.users.map((u) => ({
                value: u.id,
                label: u.name,
                keywords: [u.handle],
                u,
              })),
            ]}
            selected={[assigneeId ?? '']}
            onselect={(v) => (assigneeId = v || null)}
            triggerLabel="Assignee"
            title={tips.assignee}
            triggerClass="border border-border"
            testid="create-assignee"
          >
            {#snippet trigger()}<Avatar
                user={assignee}
                size={16}
                field="Assignee"
                decorative
              /><span>{assignee?.name ?? 'Assignee'}</span>{/snippet}
            {#snippet item(it)}<Avatar user={it.u} size={16} /><span>{it.label}</span>{/snippet}
          </Picker>
          {#if project.repos.length}
            <Picker
              items={[
                { value: '', label: 'No repository' },
                ...project.repos.map((r) => ({ value: r.fullName, label: r.fullName })),
              ]}
              selected={[repo ?? '']}
              onselect={(v) => (pickedRepo = v || null)}
              triggerLabel="Repository"
              triggerClass="border border-border"
              testid="create-repo"
            >
              {#snippet trigger()}<GitBranch size={14} /><span class={repo ? '' : 'text-fg-muted'}
                  >{repo ?? 'Repository'}</span
                >{/snippet}
            </Picker>
          {/if}
          <Picker
            items={project.labels.map((l) => ({ value: l.id, label: l.name, l }))}
            selected={labelIds}
            multiple
            onselect={toggleLabel}
            oncreate={project.canWrite ? createLabel : undefined}
            createText={(name) => `Create label “${name}”`}
            testid="create-labels"
            triggerLabel="Labels"
            triggerClass="border border-border"
          >
            {#snippet trigger()}
              {#if labelIds.length}
                {#each labels as l (l.id)}<LabelChip label={l} />{/each}
              {:else}<span class="text-fg-muted">Labels</span>{/if}
            {/snippet}
            {#snippet item(it)}<span class="size-2.5 rounded-full" style:background={it.l.color}
              ></span><span>{it.label}</span>{/snippet}
          </Picker>
        </div>
        <div class="flex items-center gap-3 border-t border-border px-4 py-2.5">
          <label class="flex shrink-0 items-center gap-1.5 text-xs text-fg-muted">
            <input type="checkbox" bind:checked={createMore} /> Create more
          </label>
          {#if createMore && created}
            {@const last = created}
            <p class="min-w-0 truncate text-xs text-fg-muted" data-testid="create-last">
              Created <a
                href={href(`/i/${last.key}`)}
                class="font-medium text-accent hover:underline"
                onclick={(event) => onCreatedClick(event, last.key)}
                ><span class="font-mono">{last.key}</span> {last.title}</a
              >
            </p>
          {/if}
          <button
            type="submit"
            disabled={!title.trim() || busy || !project.loaded}
            data-testid="create-submit"
            class="{btn.primary} ml-auto">Create issue</button
          >
        </div>
      </form>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
