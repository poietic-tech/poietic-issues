import type { APIRequestContext } from '@playwright/test';
import { choose, expect, row, test } from './fixtures.ts';

const origin = `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}`;
/** Unique per run, so retries and repeats don't collide with data made earlier. */
const unique = (prefix: string) => `${prefix}${Date.now().toString(36).toUpperCase().slice(-6)}`;

async function post(request: APIRequestContext, path: string, data: Record<string, unknown>) {
  const res = await request.post(`/api/v1${path}`, { data, headers: { origin } });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as { key: string };
}

test('the global view lists open issues across projects, with filters and grouping', async ({
  page,
  browser,
}) => {
  const a = unique('GA');
  const b = unique('GB');
  // A marker in every title, so the search isolates this test's issues from everything else.
  const marker = unique('across');
  await post(page.request, '/projects', { key: a, name: 'Alpha', visibility: 'public' });
  await post(page.request, '/projects', { key: b, name: 'Beta' });
  const openA = (await post(page.request, `/projects/${a}/issues`, { title: `${marker} one` })).key;
  const openB = (
    await post(page.request, `/projects/${b}/issues`, { title: `${marker} two`, priority: 1 })
  ).key;
  const doneB = (
    await post(page.request, `/projects/${b}/issues`, { title: `${marker} done`, status: 'Done' })
  ).key;

  // The sidebar leads to the view; it starts with open issues, grouped by project.
  await page.goto(`/p/${a}`);
  await page.getByTestId('nav-all-issues').click();
  await expect(page).toHaveURL(/\/issues$/);
  await expect(
    page.getByTestId('global-scope').getByRole('radio', { name: 'Open' }),
  ).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('search').fill(marker);
  await expect(row(page, openA)).toBeVisible();
  await expect(row(page, openB)).toBeVisible();
  await expect(row(page, doneB)).toHaveCount(0);
  await expect(page.getByTestId('issue-count')).toHaveText('2 issues');
  // Each row shows its key, which carries the project key; each project has its own group.
  await expect(row(page, openB)).toContainText(openB);
  await expect(page.locator(`[data-testid="list-group"][data-group="${a}"]`)).toBeVisible();
  await expect(page.locator(`[data-testid="list-group"][data-group="${b}"]`)).toBeVisible();

  // Closed issues; then every issue.
  await page.getByTestId('global-scope').getByRole('radio', { name: 'Closed' }).click();
  await expect(row(page, doneB)).toBeVisible();
  await expect(row(page, openA)).toHaveCount(0);
  await page.getByTestId('global-scope').getByRole('radio', { name: 'All' }).click();
  await expect(page.getByTestId('issue-count')).toHaveText('3 issues');

  // A project filter, kept in the URL so the view can be shared.
  await page.getByTestId('filter-project').click();
  await page.getByRole('option', { name: /Beta/ }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('issue-count')).toHaveText('2 issues');
  await expect(row(page, openA)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`project=${b}`));
  // "is not" excludes the project instead.
  await page.getByTestId('filter-project-op').click();
  await expect(row(page, openA)).toBeVisible();
  await expect(row(page, openB)).toHaveCount(0);
  await page.getByTestId('filter-project-op').click();
  await expect(row(page, openB)).toBeVisible();

  // Grouping by priority instead of project.
  await choose(page, 'Group by', 'By priority');
  await expect(page.locator('[data-testid="list-group"][data-group="Urgent"]')).toBeVisible();

  // A row opens in the peek panel, editable with its own project's access.
  await row(page, openB)
    .getByRole('button', { name: `${marker} two` })
    .click();
  await expect(page.getByTestId('peek-panel').getByTestId('issue-detail')).toBeVisible();
  await expect(page.getByTestId('peek-panel').getByTestId('issue-title')).toHaveValue(
    `${marker} two`,
  );

  // Signed out, only public projects' issues show.
  const anon = await browser.newContext();
  const p = await anon.newPage();
  await p.goto(`/issues?q=${marker}`);
  await expect(row(p, openA)).toBeVisible();
  await expect(p.getByTestId('issue-count')).toHaveText('1 issues');
  await expect(row(p, openB)).toHaveCount(0);
  await anon.close();
});
