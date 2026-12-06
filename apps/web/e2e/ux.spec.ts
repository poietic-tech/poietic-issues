import { apiCreateIssue, expect, openList, test } from './fixtures.ts';

test.describe('phone layout', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('opens the navigation drawer and shows issue titles', async ({ page }) => {
    const key = await apiCreateIssue(page.request, { title: 'Visible on a phone' });
    await page.goto('/p/ENG');
    const row = page.locator(`[data-testid="issue-row"][data-key="${key}"]`);
    await expect(row.getByText('Visible on a phone')).toBeVisible();

    await expect(page.getByTestId('nav-board')).not.toBeInViewport();
    await page.getByTestId('open-menu').click();
    await expect(page.getByTestId('nav-board')).toBeInViewport();
    await page.getByTestId('nav-board').click();
    await expect(page).toHaveURL(/\/p\/ENG\/board$/);
    await expect(page.getByTestId('nav-board')).not.toBeInViewport(); // drawer closes on navigation
  });

  test('stacks issue properties under the title', async ({ page }) => {
    const key = await apiCreateIssue(page.request, { title: 'Stacked properties' });
    await page.goto(`/i/${key}`);
    const title = await page.getByTestId('issue-title').boundingBox();
    const props = await page.getByTestId('issue-properties').boundingBox();
    expect(props!.y).toBeGreaterThan(title!.y + title!.height - 1);
    expect(props!.x + props!.width).toBeLessThanOrEqual(390);
  });
});

test('wraps long titles in the peek panel', async ({ page }) => {
  const title =
    'A deliberately long issue title that would never fit on a single line of the side panel';
  const key = await apiCreateIssue(page.request, { title });
  await openList(page);
  await page.locator(`[data-testid="issue-row"][data-key="${key}"]`).getByText(title).click();
  const field = page.getByTestId('peek-panel').getByTestId('issue-title');
  await expect(field).toHaveValue(title);
  const clipped = await field.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
  expect(clipped).toBe(false);
});

test('explains empty results and offers a way out', async ({ page }) => {
  await openList(page);
  await page.getByTestId('search').fill('no issue has this title zzz');
  await expect(page.getByTestId('empty-list')).toContainText('No issues match these filters');
  await page.getByRole('button', { name: 'Reset view' }).click();
  await expect(page.getByTestId('issue-row').first()).toBeVisible();
});

test('shows helpful pages for missing issues and unknown URLs', async ({ page }) => {
  await page.goto('/i/ENG-99999');
  await expect(page.getByTestId('issue-error')).toContainText('ENG-99999 doesn’t exist');
  await page.getByRole('link', { name: 'Back to ENG issues' }).click();
  await expect(page).toHaveURL(/\/p\/ENG/);

  await page.goto('/definitely/not/a/page');
  await expect(page.getByTestId('error-page')).toContainText('This page doesn’t exist');
});

test('creates a project with a default type, then renames it', async ({ page }) => {
  await openList(page);
  const name = `Launch ${Date.now() % 100000}`;
  await page.getByTestId('new-project').click();
  await page.getByTestId('project-name').fill(name);
  const key = await page.getByTestId('project-key').inputValue();
  expect(key).toMatch(/^L[A-Z0-9]+$/);
  await page.getByTestId('project-key').fill(`L${Date.now() % 100000}`);
  const finalKey = await page.getByTestId('project-key').inputValue();
  const defaultType = page.getByTestId('project-default-type');
  await expect(defaultType).toContainText('No default');
  await defaultType.click();
  await page.getByRole('option', { name: 'Bug' }).click();
  await expect(defaultType).toContainText('Bug');
  await page.getByTestId('create-project-submit').click();
  await expect(page).toHaveURL(new RegExp(`/p/${finalKey}$`));
  await expect(page.getByTestId('empty-list')).toContainText('No issues yet');
  const created = (await (await page.request.get(`/api/v1/projects/${finalKey}`)).json()) as {
    defaultTypeId: string | null;
  };
  const types = (await (
    await page.request.get(`/api/v1/projects/${finalKey}/issue-types`)
  ).json()) as { data: { id: string; name: string }[] };
  expect(types.data.find((t) => t.id === created.defaultTypeId)?.name).toBe('Bug');

  await page.goto(`/p/${finalKey}/settings`);
  const input = page.getByLabel('Project name');
  await input.fill(`${name} (renamed)`);
  await input.press('Tab');
  await expect(page.getByRole('navigation', { name: 'Main' })).toContainText(`${name} (renamed)`);
});

test('board columns collapse, remember it, and scroll into view', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto('/p/ENG/board');
  const backlog = page.locator('[data-testid="board-column"][data-column="Backlog"]');
  await backlog.locator('header').hover();
  await page.getByRole('button', { name: 'Collapse Backlog' }).click();
  await expect(
    page.locator('[data-testid="board-column-collapsed"][data-column="Backlog"]'),
  ).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Expand Backlog' }).click();
  await expect(backlog).toBeVisible();

  const canceled = page.locator('[data-testid="board-column"][data-column="Canceled"]');
  await expect(canceled).not.toBeInViewport();
  await expect(async () => {
    if (await page.getByTestId('board-scroll-right').isVisible())
      await page.getByTestId('board-scroll-right').click();
    await expect(canceled).toBeInViewport({ ratio: 0.9, timeout: 800 });
  }).toPass({ timeout: 8000 });
  await expect(page.getByTestId('board-scroll-right')).toBeHidden();
});

test('issue sections explain what is empty and show sub-issue progress', async ({ page }) => {
  const parent = await apiCreateIssue(page.request, { title: 'Parent with progress' });
  await page.goto(`/i/${parent}`);
  await expect(page.getByTestId('sub-issues')).toContainText('No sub-issues');
  await expect(page.getByTestId('links')).toContainText('No linked issues');
  await apiCreateIssue(page.request, { title: 'Child one', parent });
  await page.reload();
  await expect(page.getByRole('progressbar', { name: 'Sub-issues done' })).toHaveAttribute(
    'aria-valuemax',
    '1',
  );
});

test('never asks the API for project data without a project key', async ({ page }) => {
  const keyless: string[] = [];
  page.on('request', (r) => {
    if (/\/api\/v1\/projects\/\//.test(r.url())) keyless.push(r.url());
  });
  await page.goto('/'); // redirects to the first project
  await expect(page).toHaveURL(/\/p\/ENG$/);
  await expect(page.getByTestId('issue-row').first()).toBeVisible();
  await page.goto('/p/ENG/board');
  await expect(page.getByTestId('nav-board')).toBeVisible();
  expect(keyless).toEqual([]);
});

test('a project that fails to load says so, with a retry, in the view and in settings', async ({
  page,
}) => {
  let fail = true;
  await page.route(/\/api\/v1\/projects\/ENG(\?.*)?$/, (route) =>
    fail
      ? route.fulfill({
          status: 500,
          contentType: 'application/problem+json',
          body: JSON.stringify({ title: 'Internal error', status: 500, code: 'INTERNAL' }),
        })
      : route.fallback(),
  );
  // Server errors are retried twice (1s, then 2s) before the error shows.
  await page.goto('/p/ENG');
  const error = page.getByTestId('project-error');
  await expect(error).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('filter-bar')).toHaveCount(0);
  await expect(page.getByLabel('Loading issues')).toHaveCount(0);
  fail = false;
  await error.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('issue-row').first()).toBeVisible();

  fail = true;
  await page.goto('/p/ENG/settings');
  await expect(error).toBeVisible({ timeout: 10_000 });
  fail = false;
  await error.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('settings-statuses')).toBeVisible();
});

test('saved views that fail to load do not block the project', async ({ page }) => {
  let attempts = 0;
  await page.route(/\/api\/v1\/projects\/ENG\/views(\?.*)?$/, (route) => {
    attempts++;
    return route.fulfill({
      status: 500,
      contentType: 'application/problem+json',
      body: JSON.stringify({ title: 'Internal error', status: 500, code: 'INTERNAL' }),
    });
  });
  await page.goto('/p/ENG');
  await expect(page.getByTestId('issue-row').first()).toBeVisible();
  // Server errors are retried twice (1s, then 2s); once the views query has given up, the project still shows.
  await expect.poll(() => attempts, { timeout: 10_000 }).toBe(3);
  await page.waitForTimeout(500); // let the last failure settle before checking it is not shown
  await expect(page.getByTestId('project-error')).toHaveCount(0);
  await expect(page.getByTestId('issue-row').first()).toBeVisible();
});

test('a missing project shows only the not-found state, without the view header', async ({
  page,
}) => {
  await page.goto('/p/NOSUCH');
  await expect(page.getByTestId('project-not-found')).toBeVisible();
  await expect(page.getByTestId('view-menu')).toHaveCount(0);
  await expect(page.getByTestId('filter-bar')).toHaveCount(0);
  await expect(page.getByTestId('issue-count')).toHaveCount(0);
  await expect(page.getByTestId('display-options')).toHaveCount(0);
});

test('changing the list’s filters keeps the peek panel open', async ({ page }) => {
  // The view's filters live in the URL query; rewriting it must not drop the page state holding the peek.
  const title = `Peek survives a filter ${Date.now()}`;
  const key = await apiCreateIssue(page.request, { title });
  await openList(page);
  const word = title.split(' ').at(-1)!;
  await page.getByTestId('search').fill(word);
  await page.getByRole('button', { name: title }).click();
  const panel = page.getByTestId('peek-panel');
  await expect(panel.getByTestId('issue-detail')).toHaveAttribute('data-issue', key);
  await page.getByTestId('search').fill(title);
  await expect(page).toHaveURL(/[?&]v=/);
  await expect.poll(() => page.url()).toContain('v=');
  await page.waitForTimeout(500); // let any debounced URL write land
  await expect(panel.getByTestId('issue-detail')).toHaveAttribute('data-issue', key);
});
