<script lang="ts">
  import CalendarDays from '@lucide/svelte/icons/calendar-days';
  import GitBranch from '@lucide/svelte/icons/git-branch';
  import MessageSquare from '@lucide/svelte/icons/message-square';
  import type { Issue } from '../api.ts';
  import { isOverdue, relativeTime, repoUrl, shortDate } from '../format.ts';
  import { issueTip } from '../project-directory.svelte.ts';
  import type { ProjectData } from '../project-data.svelte.ts';
  import { fieldTooltip } from '../tooltips.ts';
  import AssigneePicker from './AssigneePicker.svelte';
  import CustomFieldValue from './CustomFieldValue.svelte';
  import Avatar from './Avatar.svelte';
  import LabelChip from './LabelChip.svelte';
  import PriorityPicker from './PriorityPicker.svelte';
  import StatusPicker from './StatusPicker.svelte';
  import TypeBadge from './TypeBadge.svelte';

  /**
   * Renders one field-registry field of an issue compactly — used for list columns and board card fields.
   * Status, priority and assignee are editable in place (given write access); custom fields (`cf:<key>`)
   * render their value.
   */
  let {
    issue,
    field,
    project,
    compact = false,
    nowrap = false,
  }: {
    issue: Issue;
    field: string;
    project: ProjectData;
    compact?: boolean;
    /** Keep multi-value fields (labels) on one line, clipping extras (list cells). */
    nowrap?: boolean;
  } = $props();

  const DATE_FIELDS = { createdAt: 'Created', updatedAt: 'Updated', completedAt: 'Completed' };
</script>

{#if field === 'key'}
  <span class="shrink-0 font-mono text-xs text-fg-subtle" title={issueTip(issue.key, issue.title)}
    >{issue.key}</span
  >
{:else if field === 'title'}
  <span class="truncate">{issue.title}</span>
{:else if field === 'status'}
  <StatusPicker
    {issue}
    statuses={project.statuses}
    showLabel={!compact}
    readonly={!project.canWrite}
  />
{:else if field === 'type'}
  {#if issue.type}<span class="text-xs text-fg-muted"
      ><TypeBadge name={issue.type.name} color={issue.type.color} showLabel={!compact} /></span
    >{/if}
{:else if field === 'priority'}
  <PriorityPicker {issue} showLabel={!compact} readonly={!project.canWrite} />
{:else if field === 'assignee'}
  <AssigneePicker {issue} users={project.users} showLabel={!compact} readonly={!project.canWrite} />
{:else if field === 'creator'}
  <span class="inline-flex items-center gap-1.5 text-xs text-fg-muted"
    ><Avatar
      user={issue.creator}
      size={16}
      field="Creator"
      decorative={!compact}
    />{#if !compact}{issue.creator.name}{/if}</span
  >
{:else if field === 'labels'}
  {#if issue.labels.length}<span
      class="flex min-w-0 gap-1 {nowrap ? 'overflow-hidden' : 'flex-wrap'}"
      >{#each issue.labels as l (l.id)}<LabelChip label={l} />{/each}</span
    >{/if}
{:else if field === 'repo'}
  {#if issue.repo}<a
      href={repoUrl(project.repos, issue.repo)}
      target="_blank"
      rel="noreferrer"
      onclick={(e) => e.stopPropagation()}
      class="truncate text-xs text-fg-muted hover:text-fg hover:underline"
      title="Open on GitHub">{issue.repo}</a
    >{/if}
{:else if field === 'estimate'}
  {#if issue.estimate !== null}<span
      class="rounded border border-border px-1 text-xs text-fg-muted"
      title={fieldTooltip('Estimate', issue.estimate)}>{issue.estimate}</span
    >{/if}
{:else if field === 'dueDate'}
  {#if issue.dueDate}
    <span
      class="inline-flex items-center gap-1 text-xs {isOverdue(
        issue.dueDate,
        issue.status.category === 'completed' || issue.status.category === 'canceled',
      )
        ? 'text-danger'
        : 'text-fg-muted'}"
      title={fieldTooltip('Due date', shortDate(issue.dueDate))}
      ><CalendarDays size={12} /><span class="sr-only">Due date:</span>{shortDate(
        issue.dueDate,
      )}</span
    >
  {/if}
{:else if field === 'commentCount'}
  {#if issue.commentCount}<span
      class="inline-flex items-center gap-1 text-xs text-fg-muted"
      title={fieldTooltip('Comments', issue.commentCount)}
      ><MessageSquare size={12} /><span class="sr-only">Comments:</span>{issue.commentCount}</span
    >{/if}
{:else if field === 'childCount'}
  {#if issue.childCount}<span
      class="inline-flex items-center gap-1 text-xs text-fg-muted"
      title={fieldTooltip('Sub-issues', issue.childCount)}
      ><GitBranch size={12} /><span class="sr-only">Sub-issues:</span>{issue.childCount}</span
    >{/if}
{:else if field === 'parent'}
  {#if issue.parent}<span
      class="truncate text-xs text-fg-subtle"
      title={issueTip(issue.parent.key, issue.parent.title)}>↳ {issue.parent.key}</span
    >{/if}
{:else if field === 'createdAt' || field === 'updatedAt' || field === 'completedAt'}
  {#if issue[field]}<span
      class="text-xs whitespace-nowrap text-fg-subtle"
      title={fieldTooltip(DATE_FIELDS[field], issue[field]!)}>{relativeTime(issue[field]!)}</span
    >{/if}
{:else if field.startsWith('cf:')}
  {@const cf = project.customFields.find((f) => f.key === field.slice(3))}
  {#if cf}<CustomFieldValue {issue} field={cf} users={project.users} />{/if}
{/if}
