import { apiCreateIssue, choose, expect, openList, test } from './fixtures.ts';

test('sorts by a column header on the server, ascending then descending', async ({ page }) => {
  const tag = `Column sort ${Date.now()}`;
  const low = await apiCreateIssue(page.request, { title: `${tag} low`, priority: 4 });
  const urgent = await apiCreateIssue(page.request, { title: `${tag} urgent`, priority: 1 });
  const medium = await apiCreateIssue(page.request, { title: `${tag} medium`, priority: 3 });
  await openList(page);
  await page.getByTestId('search').fill(tag);
  const rows = page.getByTestId('issue-row');
  await expect(rows).toHaveCount(3);

  const header = page.getByRole('button', { name: /^Priority/ });
  await expect(header).not.toHaveAttribute('data-sort');

  const asc = page.waitForRequest((r) => /[?&]sort=priority(&|$)/.test(r.url()));
  await header.click();
  await asc;
  await expect(header).toHaveAttribute('data-sort', 'asc');
  await expect(header).toHaveAccessibleName('Priority, sorted ascending');
  await expect(rows.first()).toHaveAttribute('data-key', urgent);
  await expect(rows.last()).toHaveAttribute('data-key', low);
  await expect(page).toHaveURL(/[?&]v=/);
  await expect(page.getByTestId('view-modified')).toBeVisible();

  const desc = page.waitForRequest((r) => /[?&]sort=-priority(&|$)/.test(r.url()));
  await header.click();
  await desc;
  await expect(header).toHaveAttribute('data-sort', 'desc');
  await expect(rows.first()).toHaveAttribute('data-key', low);
  await expect(rows.nth(1)).toHaveAttribute('data-key', medium);
  await expect(rows.last()).toHaveAttribute('data-key', urgent);

  // The sort lives in the URL, so it survives a reload.
  await page.reload();
  await expect(page.getByRole('button', { name: /^Priority/ })).toHaveAttribute(
    'data-sort',
    'desc',
  );
  await expect(rows.first()).toHaveAttribute('data-key', low);
});

test('sorts by the type, status and assignee headers', async ({ page }) => {
  const tag = `Reference sort ${Date.now()}`;
  const done = await apiCreateIssue(page.request, {
    title: `${tag} done`,
    status: 'Done',
    type: 'Task',
    assignee: 'grace',
  });
  const backlog = await apiCreateIssue(page.request, {
    title: `${tag} backlog`,
    status: 'Backlog',
    type: null,
    assignee: 'ada',
  });
  const review = await apiCreateIssue(page.request, {
    title: `${tag} review`,
    status: 'In Review',
    type: 'Bug',
    assignee: null,
  });
  await openList(page);
  // The default list groups by status and then hides the status column.
  await page.getByTestId('display-options').click();
  await choose(page, 'Group by', 'No grouping');
  await page.keyboard.press('Escape');
  await page.getByTestId('search').fill(tag);
  const rows = page.getByTestId('issue-row');
  await expect(rows).toHaveCount(3);
  const order = async (expected: string[]) => {
    for (const [n, key] of expected.entries())
      await expect(rows.nth(n)).toHaveAttribute('data-key', key);
  };

  // Each header sorts on the server, ascending first: status by workflow category, type by name with no type
  // last, assignee by name with unassigned last. A second click reverses it.
  for (const [label, field, asc] of [
    ['Status', 'status', [backlog, review, done]],
    ['Type', 'type', [review, done, backlog]],
    ['Assignee', 'assignee', [backlog, done, review]],
  ] as const) {
    const header = page.getByRole('button', { name: new RegExp(`^${label}`) });
    const up = page.waitForRequest((r) => new RegExp(`[?&]sort=${field}(&|$)`).test(r.url()));
    await header.click();
    await up;
    await expect(header).toHaveAccessibleName(`${label}, sorted ascending`);
    await order([...asc]);
    const down = page.waitForRequest((r) => new RegExp(`[?&]sort=-${field}(&|$)`).test(r.url()));
    await header.click();
    await down;
    await expect(header).toHaveAttribute('data-sort', 'desc');
    await order([...asc].reverse());
  }
});

test('resizes a column by dragging or with the keyboard, and remembers it', async ({ page }) => {
  await apiCreateIssue(page.request, { title: 'Column resize target' });
  await openList(page);
  const cell = page.locator('[data-testid="column-header"][data-column="labels"]');
  const handle = page.getByRole('separator', { name: 'Resize Labels column' });
  const start = (await cell.boundingBox())!;

  // Labels sits right of the flexible title, so its handle is on its left edge. Drag it 60px left: the
  // column, and every row's cell, grows by as much, and the divider stays under the pointer.
  const grip = (await handle.boundingBox())!;
  expect(grip.x + grip.width / 2).toBeLessThan(start.x);
  const y = grip.y + grip.height / 2;
  await page.mouse.move(grip.x + grip.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 - 60, y, { steps: 5 });
  await page.mouse.up();
  const dragged = Math.round(start.width + 60);
  await expect.poll(async () => Math.round((await cell.boundingBox())!.width)).toBe(dragged);
  expect(Math.round((await handle.boundingBox())!.x)).toBe(Math.round(grip.x - 60));
  expect(Math.round((await cell.boundingBox())!.x + (await cell.boundingBox())!.width)).toBe(
    Math.round(start.x + start.width),
  );
  await expect(handle).toHaveAttribute('aria-valuenow', String(dragged));
  const rowCell = page.getByTestId('issue-row').first().locator('[data-field="labels"]');
  expect(Math.round((await rowCell.boundingBox())!.width)).toBe(dragged);
  // A drag doesn't sort.
  await expect(page).not.toHaveURL(/[?&]v=/);

  // The keyboard moves the divider too (right narrows this column), never below the minimum, and the
  // width survives a reload.
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await expect(handle).toHaveAttribute('aria-valuenow', String(dragged - 16));
  await page.keyboard.press('Home');
  await expect(handle).toHaveAttribute('aria-valuenow', '32');
  await page.keyboard.press('ArrowLeft');
  await expect(handle).toHaveAttribute('aria-valuenow', '48');
  await page.reload();
  await expect.poll(async () => Math.round((await cell.boundingBox())!.width)).toBe(48);

  // Double-click goes back to the default width.
  await handle.dblclick();
  await expect(handle).not.toHaveAttribute('aria-valuenow');
  await expect
    .poll(async () => Math.round((await cell.boundingBox())!.width))
    .toBe(Math.round(start.width));
});

test('sort and resize controls show without hovering', async ({ page }) => {
  await openList(page);
  await page.mouse.move(0, 0);
  // Every sortable header shows its sort hint, faintly, before it is hovered.
  const hint = page.getByRole('button', { name: /^Title/ }).locator('svg');
  expect(Number(await hint.evaluate((el) => getComputedStyle(el).opacity))).toBeGreaterThan(0);
  // Icon-only columns show their icon, named for screen readers.
  await expect(
    page
      .getByTestId('column-header')
      .and(page.locator('[data-column="assignee"]'))
      .locator('svg')
      .first(),
  ).toBeVisible();
  // Each resize handle draws a divider.
  const divider = await page
    .getByTestId('column-resize')
    .first()
    .evaluate((el) => getComputedStyle(el, '::after').backgroundColor);
  expect(divider).not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
});
