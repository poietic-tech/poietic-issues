import type { APIRequestContext } from '@playwright/test';
import { apiCreateIssue, choose, expect, openList, row, test } from './fixtures.ts';

/** Type is a primary attribute (#100): a shortcut sets it, lists show it by name, and lists group by it. */

async function typeOf(request: APIRequestContext, key: string): Promise<string | null> {
  const res = await request.get(`/api/v1/issues/${key}`);
  return ((await res.json()) as { type: { name: string } | null }).type?.name ?? null;
}

test('T sets the type of the focused or selected issues, including no type', async ({ page }) => {
  const tag = `Type key ${Date.now()}`;
  const a = await apiCreateIssue(page.request, { title: `${tag} A`, type: null });
  const b = await apiCreateIssue(page.request, { title: `${tag} B`, type: null });
  await openList(page);
  await page.getByTestId('search').fill(tag);
  await expect(page.getByTestId('issue-row')).toHaveCount(2);
  await page.locator('body').click({ position: { x: 5, y: 400 } });

  // One focused row.
  await page.keyboard.press('j');
  const focused = await page
    .locator('[data-testid="issue-row"][data-focused="true"]')
    .getAttribute('data-key');
  await page.keyboard.press('t');
  await expect(page.getByTestId('command-menu')).toContainText('Set type');
  await page.getByTestId('command-input').fill('Bug');
  await page.keyboard.press('Enter');
  await expect(page.getByText(`${focused}: Type → Bug`)).toBeVisible();
  await expect.poll(() => typeOf(page.request, focused!)).toBe('Bug');
  await expect(row(page, focused!).locator('[data-field="type"]')).toHaveText('Bug');

  // Both selected: one bulk change, then back to no type.
  await page.keyboard.press('x');
  await page.keyboard.press('j');
  await page.keyboard.press('x');
  await expect(page.getByTestId('selection-count')).toHaveText('2 selected');
  await page.keyboard.press('t');
  await page.getByTestId('command-input').fill('Feature');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Type → Feature on 2 issues')).toBeVisible();
  for (const key of [a, b]) await expect.poll(() => typeOf(page.request, key)).toBe('Feature');

  await page.keyboard.press('t');
  await page.getByTestId('command-input').fill('No type');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Type → none on 2 issues')).toBeVisible();
  for (const key of [a, b]) await expect.poll(() => typeOf(page.request, key)).toBeNull();
});

test('T on the issue page, and "Set type" in the command menu', async ({ page }) => {
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const key = await apiCreateIssue(page.request, { title: 'Typed from its page', type: null });
  await page.goto(`/i/${key}`);
  const detail = page.getByTestId('issue-detail');
  await expect(detail.getByTestId('type-picker')).toContainText('Set type');
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('t');
  await page.getByTestId('command-input').fill('Task');
  await page.keyboard.press('Enter');
  await expect(detail.getByTestId('type-picker')).toContainText('Task');

  await page.keyboard.press(`${mod}+k`);
  await page.getByTestId('command-input').fill('Set type');
  await page.keyboard.press('Enter');
  await page.getByTestId('command-input').fill('Bug');
  await page.keyboard.press('Enter');
  await expect(detail.getByTestId('type-picker')).toContainText('Bug');
  await expect.poll(() => typeOf(page.request, key)).toBe('Bug');

  await page.keyboard.press('?');
  await expect(page.getByTestId('shortcuts-dialog')).toContainText('Set type');
});

test('the list shows a Type column by default, with names, editable in place', async ({ page }) => {
  const bug = await apiCreateIssue(page.request, { title: 'Listed bug', type: 'Bug' });
  const none = await apiCreateIssue(page.request, { title: 'Listed untyped', type: null });
  await openList(page);
  await expect(page.locator('[data-testid="column-header"][data-column="type"]')).toHaveText(
    'Type',
  );
  // Right after status, before priority.
  const columns = await page
    .locator('[data-testid="list-header"] [data-testid="column-header"]')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.column));
  expect(columns.indexOf('type')).toBe(columns.indexOf('priority') - 1);

  const cell = row(page, bug).locator('[data-field="type"]');
  await expect(cell).toHaveText('Bug');
  await expect(row(page, none).locator('[data-field="type"]')).toHaveText('Set type');

  await cell.getByTestId('type-picker').click();
  await page.getByRole('option', { name: 'Feature' }).click();
  await expect(cell).toHaveText('Feature');
  await expect.poll(() => typeOf(page.request, bug)).toBe('Feature');
});

test('the list groups by type, and hides the type column then', async ({ page }) => {
  const key = await apiCreateIssue(page.request, { title: 'Grouped bug', type: 'Bug' });
  await openList(page);
  await page.getByTestId('display-options').click();
  await choose(page, 'Group by', 'Type');
  await page.keyboard.press('Escape');
  const bugs = page.locator('[data-testid="list-group"][data-group="Bug"]');
  await expect(bugs).toBeVisible();
  await expect(page.locator('[data-testid="list-group"]').first()).toHaveAttribute(
    'data-group',
    'No type',
  );
  await expect(row(page, key)).toBeVisible();
  await expect(page.locator('[data-testid="column-header"][data-column="type"]')).toHaveCount(0);
});

test('the global view shows type names and groups by type across projects', async ({ page }) => {
  const key = await apiCreateIssue(page.request, { title: 'Globally typed', type: 'Bug' });
  await page.goto('/issues?group=type');
  await expect(page.locator('[data-testid="list-group"][data-group="Bug"]')).toBeVisible();
  await expect(row(page, key)).toBeVisible();
  await page.goto('/issues?group=none');
  await expect(row(page, key).locator('[data-field="type"]')).toHaveText('Bug');
});
