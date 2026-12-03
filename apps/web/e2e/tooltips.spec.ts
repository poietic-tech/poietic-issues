import type { APIRequestContext } from '@playwright/test';
import { apiCreateIssue, expect, openList, row, test } from './fixtures.ts';

const origin = `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}`;
/** Unique per run, so retries and repeats don't collide with data made earlier. */
const unique = (prefix: string) => `${prefix}${Date.now().toString(36).toUpperCase().slice(-6)}`;

async function post(request: APIRequestContext, path: string, data: Record<string, unknown>) {
  const res = await request.post(`/api/v1${path}`, { data, headers: { origin } });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as { key: string };
}

test('project and issue keys show the project and the issue on hover', async ({ page }) => {
  const key = unique('TT');
  const marker = unique('tips');
  await post(page.request, '/projects', {
    key,
    name: 'Tooltip project',
    description: 'Where hover text is tested.',
  });
  const parent = (
    await post(page.request, `/projects/${key}/issues`, { title: `${marker} parent` })
  ).key;
  const child = (
    await post(page.request, `/projects/${key}/issues`, { title: `${marker} child`, parent })
  ).key;
  const projectTip = 'Tooltip project\nWhere hover text is tested.';

  // The global view: the project's group header and each row's key.
  await page.goto('/issues');
  await page.getByTestId('search').fill(marker);
  await expect(row(page, child)).toBeVisible();
  await expect(
    page.locator(`[data-testid="list-group"][data-group="${key}"]`).getByText(key, { exact: true }),
  ).toHaveAttribute('title', projectTip);
  await expect(row(page, child).getByText(child, { exact: true })).toHaveAttribute(
    'title',
    `Tooltip project\n${marker} child`,
  );
  // The sidebar's project link.
  await expect(page.getByRole('link', { name: 'Tooltip project' })).toHaveAttribute(
    'title',
    projectTip,
  );

  // The issue page: breadcrumbs (project, parent, the issue itself).
  await page.goto(`/i/${child}`);
  const detail = page.getByTestId('issue-detail');
  await expect(detail.getByRole('link', { name: key, exact: true })).toHaveAttribute(
    'title',
    projectTip,
  );
  await expect(detail.getByRole('button', { name: parent, exact: true })).toHaveAttribute(
    'title',
    `Tooltip project\n${marker} parent`,
  );

  // The parent's sub-issues list.
  await page.goto(`/i/${parent}`);
  await expect(page.getByTestId('sub-issues').getByText(child, { exact: true })).toHaveAttribute(
    'title',
    `Tooltip project\n${marker} child`,
  );
});

test('value icons name their field and value on hover', async ({ page }) => {
  const urgent = await apiCreateIssue(page.request, {
    title: 'Hover the icons',
    priority: 1,
    assignee: 'ada',
    estimate: 3,
  });
  const plain = await apiCreateIssue(page.request, { title: 'Nothing set', priority: 0 });

  // List rows: icon-only pickers say what they show, and carry it in their accessible name.
  await openList(page);
  const r = row(page, urgent);
  await expect(r.getByTestId('priority-picker')).toHaveAttribute('title', 'Priority: Urgent');
  await expect(r.getByTestId('priority-picker')).toHaveAccessibleName(
    'Change priority (Priority: Urgent)',
  );
  await expect(r.getByTestId('assignee-picker')).toHaveAttribute('title', /^Assignee: .*\(@ada\)/);
  const p = row(page, plain);
  await expect(p.getByTestId('priority-picker')).toHaveAttribute('title', 'Priority: None');
  await expect(p.getByTestId('assignee-picker')).toHaveAttribute('title', 'Assignee: Unassigned');

  // Board cards show the same.
  await page.goto('/p/ENG/board');
  const card = page.locator(`[data-testid="issue-card"][data-key="${urgent}"]`);
  await expect(card.getByTestId('priority-picker')).toHaveAttribute('title', 'Priority: Urgent');

  // The issue's properties, where each value is also written out.
  await page.goto(`/i/${urgent}`);
  const props = page.getByTestId('issue-properties');
  await expect(props.getByTestId('status-picker')).toHaveAttribute('title', /^Status: \S/);
  await expect(props.getByTestId('assignee-picker')).toHaveAttribute('title', /^Assignee: /);

  // Read-only rows (the global view) too: the icon itself is named for assistive tech.
  await page.goto('/issues');
  await page.getByTestId('search').fill('Hover the icons');
  const g = row(page, urgent);
  await expect(g.getByTestId('priority-picker')).toHaveAttribute('title', 'Priority: Urgent');
  await expect(g.getByRole('img', { name: 'Priority: Urgent' })).toBeVisible();
});

test('the create dialog names its project and the values it will set', async ({ page }) => {
  const key = unique('TD');
  await post(page.request, '/projects', {
    key,
    name: 'Bladderwrack',
    description: 'Where new issues start.',
  });
  const tip = 'Bladderwrack\nWhere new issues start.';

  await page.goto(`/p/${key}`);
  await page.getByTestId('empty-list').getByRole('button', { name: 'New issue' }).click();
  const dialog = page.getByTestId('create-issue-dialog');
  const chip = dialog.getByTestId('create-project');
  await expect(chip).toHaveAttribute('title', tip);
  await expect(chip).toHaveAccessibleName(`Project (${tip})`);
  await expect(dialog.getByTestId('create-status')).toHaveAttribute('title', /^Status: \S/);
  await expect(dialog.getByTestId('create-priority')).toHaveAttribute('title', 'Priority: Medium');
  await expect(dialog.getByTestId('create-priority')).toHaveAccessibleName(
    'Priority (Priority: Medium)',
  );
  await expect(dialog.getByTestId('create-assignee')).toHaveAttribute(
    'title',
    'Assignee: Unassigned',
  );

  // Picked values follow.
  await dialog.getByTestId('create-priority').click();
  await page.getByRole('option', { name: 'Urgent' }).click();
  await expect(dialog.getByTestId('create-priority')).toHaveAttribute('title', 'Priority: Urgent');
  await dialog.getByTestId('create-assignee').click();
  await page.getByRole('option', { name: /Ada/ }).click();
  await expect(dialog.getByTestId('create-assignee')).toHaveAttribute(
    'title',
    /^Assignee: .*\(@ada\)/,
  );

  // The project picker's keys say which project they are.
  await chip.click();
  await expect(
    page.getByRole('option', { name: /Bladderwrack/ }).getByText(key, { exact: true }),
  ).toHaveAttribute('title', tip);
});

test('settings pages name project keys and status icons', async ({ page }) => {
  const key = unique('TS');
  await post(page.request, '/projects', {
    key,
    name: 'Quillwort',
    description: 'Hooks and workflow.',
  });

  // The workflow's status glyphs say which category they show.
  await page.goto(`/p/${key}/settings`);
  await expect(
    page.getByTestId('settings-statuses').getByTestId('status-category-icon').first(),
  ).toHaveAttribute('title', /^Category: (Backlog|Unstarted|Started|Completed|Canceled)$/);

  // A webhook scoped to the project shows its key, named on hover.
  await post(page.request, '/webhooks', {
    url: 'http://127.0.0.1:9/tooltips-e2e',
    eventTypes: ['comment.created'],
    project: key,
  });
  await page.goto('/settings/webhooks');
  await expect(
    page.getByTestId('webhook-project').filter({ hasText: key }).first(),
  ).toHaveAttribute('title', 'Quillwort\nHooks and workflow.');
});
