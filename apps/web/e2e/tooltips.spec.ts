import type { APIRequestContext } from '@playwright/test';
import { expect, row, test } from './fixtures.ts';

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
