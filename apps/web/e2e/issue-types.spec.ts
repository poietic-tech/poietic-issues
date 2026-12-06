import { apiCreateIssue, expect, openList, row, test } from './fixtures.ts';

test('sets, shows, filters and clears an issue type, and records the change', async ({ page }) => {
  const key = await apiCreateIssue(page.request, { title: 'Needs a type' });
  await page.goto(`/i/${key}`);
  const detail = page.getByTestId('issue-detail');
  await expect(detail.getByTestId('type-picker')).toContainText('Set type');
  await detail.getByTestId('type-picker').click();
  await page.getByRole('option', { name: 'Bug' }).click();
  await expect(detail.getByTestId('type-picker')).toContainText('Bug');
  await expect(detail.getByTestId('activity')).toContainText('set type to Bug');

  await page.reload();
  await expect(detail.getByTestId('type-picker')).toContainText('Bug');

  // The Type quick filter narrows the list to bugs.
  await openList(page);
  await page.getByTestId('filter-type').click();
  await page.getByRole('option', { name: 'Bug' }).click();
  await page.keyboard.press('Escape');
  await expect(row(page, key)).toBeVisible();
  // Seeded issues of other types, or none, drop out.
  await expect(
    page.getByTestId('issue-row').filter({ hasText: 'Write the API guide' }),
  ).toHaveCount(0);
  await expect(
    page.getByTestId('issue-row').filter({ hasText: 'Kanban board with customizable cards' }),
  ).toHaveCount(0);

  await page.goto(`/i/${key}`);
  await detail.getByTestId('type-picker').click();
  await page.getByRole('option', { name: 'No type' }).click();
  await expect(detail.getByTestId('activity')).toContainText('removed the type');
});

test('creates an issue with a type from the create dialog', async ({ page }) => {
  await openList(page);
  await page.keyboard.press('c');
  const dialog = page.getByTestId('create-issue-dialog');
  await dialog.getByTestId('create-title').fill('Typed from the dialog');
  await expect(dialog.getByTestId('create-type')).toContainText('Task'); // the default
  await dialog.getByTestId('create-type').click();
  await page.getByRole('option', { name: 'Bug' }).click();
  await expect(dialog.getByTestId('create-type')).toContainText('Bug');
  await dialog.getByTestId('create-submit').click();
  await expect(dialog).toBeHidden();
  // The new issue opens in the peek panel (#106).
  const panel = page.getByTestId('peek-panel');
  await expect(panel.getByTestId('issue-title')).toHaveValue('Typed from the dialog');
  await expect(panel.getByTestId('type-picker')).toContainText('Bug');
});

test('adds, renames and deletes an issue type in project settings', async ({ page }) => {
  await page.goto('/p/ENG/settings');
  const section = page.getByTestId('settings-types');
  await expect(section.getByLabel('Type name', { exact: true })).toHaveCount(3);
  const name = `Spike ${Date.now()}`;
  await section.getByLabel('New type name').fill(name);
  await section.getByRole('button', { name: 'Add type' }).click();
  await expect(section.getByLabel('Type name', { exact: true })).toHaveCount(4);
  const field = section.getByLabel('Type name', { exact: true }).last();
  await expect(field).toHaveValue(name);
  await field.fill(`${name} renamed`);
  await field.press('Enter');
  await expect(page.getByText(`Saved “${name} renamed”`)).toBeVisible();
  await section.getByRole('button', { name: `Delete type ${name} renamed` }).click();
  await page.getByTestId('confirm-ok').click();
  await expect(section.getByLabel('Type name', { exact: true })).toHaveCount(3);
});

test("sets a project's default type in settings, and the create dialog starts with it", async ({
  page,
}) => {
  await page.goto('/p/ENG/settings');
  const picker = page.getByTestId('settings-types').getByTestId('settings-default-type');
  await expect(picker).toContainText('No default');
  await picker.click();
  await page.getByRole('option', { name: 'Bug' }).click();
  await expect(page.getByText('Default type saved')).toBeVisible();
  await expect(picker).toContainText('Bug');

  try {
    await openList(page);
    await page.keyboard.press('c');
    const dialog = page.getByTestId('create-issue-dialog');
    await expect(dialog.getByTestId('create-type')).toContainText('Bug');
    await dialog.getByTestId('create-title').fill('Defaulted from settings');
    await dialog.getByTestId('create-submit').click();
    await expect(dialog).toBeHidden();
    const panel = page.getByTestId('peek-panel');
    await expect(panel.getByTestId('issue-title')).toHaveValue('Defaulted from settings');
    await expect(panel.getByTestId('type-picker')).toContainText('Bug');
  } finally {
    // Other tests expect the seeded project's dialog to start with Task.
    const res = await page.request.patch('/api/v1/projects/ENG', {
      data: { defaultType: null },
      headers: { origin: `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}` },
    });
    expect(res.ok()).toBe(true);
  }
});
