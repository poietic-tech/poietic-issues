import type { Page } from '@playwright/test';
import { apiCreateIssue, expect, openList, row, test } from './fixtures.ts';

// Overlays opened to type into start with the caret in their primary field (#103, ADR 0044).

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

/** Each field shortcut, what to type in its mode, and the toast Enter then shows (for one issue). */
const SHORTCUTS = [
  { key: 's', type: 'In Progress', toast: 'Status → In Progress' },
  { key: 't', type: 'Bug', toast: 'Type → Bug' },
  { key: 'a', type: 'Grace', toast: 'Assigned to Grace Hopper' },
  { key: 'p', type: 'High', toast: 'Priority → High' },
  { key: 'l', type: 'docs', toast: 'Added docs' },
] as const;

/** Opens the list filtered to one issue and focuses its row (j), with the page (not a field) focused. */
async function focusRow(page: Page, title: string) {
  await openList(page);
  await page.getByTestId('search').fill(title);
  await expect(page.getByTestId('issue-row')).toHaveCount(1);
  await page.locator('body').click({ position: { x: 5, y: 400 } });
  await page.keyboard.press('j');
  await expect(page.locator('[data-testid="issue-row"][data-focused="true"]')).toHaveCount(1);
}

/** Types into whatever has focus (no `fill`, which would focus the field itself), then picks with Enter. */
async function typeAndPick(page: Page, text: string) {
  const input = page.getByTestId('command-input');
  await expect(input).toBeFocused();
  // The shortcut's own key never lands in the field.
  await expect(input).toHaveValue('');
  await page.keyboard.type(text);
  await expect(input).toHaveValue(text);
  await page.keyboard.press('Enter');
}

for (const s of SHORTCUTS)
  test(`${s.key.toUpperCase()} on a list row opens the command menu ready to type`, async ({
    page,
  }) => {
    const title = `Focus on open ${s.key} ${Date.now()}`;
    const key = await apiCreateIssue(page.request, { title, type: null, priority: 0 });
    await focusRow(page, title);
    await page.keyboard.press(s.key);
    await expect(page.getByTestId('command-menu')).toBeVisible();
    await typeAndPick(page, s.type);
    await expect(page.getByText(`${key}: ${s.toast}`)).toBeVisible();
    await expect(page.getByTestId('command-menu')).toBeHidden();
    // Keyboard navigation carries on afterwards.
    await page.keyboard.press('k');
    await expect(row(page, key)).toHaveAttribute('data-focused', 'true');
  });

test('field shortcuts on the issue page and in the peek panel focus the search field', async ({
  page,
}) => {
  const title = `Focus on the issue page ${Date.now()}`;
  const key = await apiCreateIssue(page.request, { title, type: null });
  await page.goto(`/i/${key}`);
  await expect(page.getByTestId('issue-detail')).toBeVisible();
  for (const s of SHORTCUTS) {
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press(s.key);
    await expect(page.getByTestId('command-input')).toBeFocused();
    await expect(page.getByTestId('command-input')).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('command-menu')).toBeHidden();
  }
  await page.keyboard.press('t');
  await typeAndPick(page, 'Feature');
  await expect(page.getByTestId('issue-detail').getByTestId('type-picker')).toContainText(
    'Feature',
  );

  // The peek panel: open the issue from the list, then press T.
  await openList(page);
  await page.getByTestId('search').fill(title);
  await row(page, key).getByRole('button', { name: title }).click();
  const panel = page.getByTestId('peek-panel');
  await expect(panel.getByTestId('issue-detail')).toHaveAttribute('data-issue', key);
  // Leave the search field without clicking: a click outside the panel would close it.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(panel).toBeVisible();
  await page.keyboard.press('t');
  await typeAndPick(page, 'Task');
  await expect(panel.getByTestId('type-picker')).toContainText('Task');
});

test('a field shortcut on a board card focuses the search field', async ({ page }) => {
  const title = `Focus on a card ${Date.now()}`;
  const key = await apiCreateIssue(page.request, { title });
  await page.goto('/p/ENG/board');
  await page.getByTestId('search').fill(title);
  await expect(page.getByTestId('issue-card')).toHaveCount(1);
  await page.locator('body').click({ position: { x: 5, y: 400 } });
  await page.keyboard.press('j');
  await page.keyboard.press('p');
  await typeAndPick(page, 'Urgent');
  await expect(page.getByText(`${key}: Priority → Urgent`)).toBeVisible();
});

test('⌘K → Set type keeps the caret in the search field, and Back does too', async ({ page }) => {
  const title = `Focus via command menu ${Date.now()}`;
  const key = await apiCreateIssue(page.request, { title, type: null });
  await focusRow(page, title);
  await page.keyboard.press(`${mod}+k`);
  const input = page.getByTestId('command-input');
  await expect(input).toBeFocused();
  await page.keyboard.type('Set type');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('command-menu')).toContainText('Set type');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('');

  // Back with the mouse returns to the root, still ready to type.
  await page.getByTestId('command-menu').getByRole('button', { name: 'Back' }).click();
  await expect(input).toBeFocused();
  // Choosing an action with the mouse does too.
  await page.getByTestId('command-menu').getByText('Set type…').click();
  await typeAndPick(page, 'Bug');
  await expect(page.getByText(`${key}: Type → Bug`)).toBeVisible();
});

test('property pickers focus their search field, so typing filters at once', async ({ page }) => {
  const title = `Focus in pickers ${Date.now()}`;
  const key = await apiCreateIssue(page.request, { title, type: null });
  await page.goto(`/i/${key}`);
  const detail = page.getByTestId('issue-detail');
  const cases = [
    { picker: 'status-picker', type: 'In Prog', option: 'In Progress' },
    { picker: 'type-picker', type: 'Fea', option: 'Feature' },
    { picker: 'assignee-picker', type: 'Grace', option: 'Grace Hopper' },
    { picker: 'priority-picker', type: 'Urg', option: 'Urgent' },
    { picker: 'label-picker', type: 'chor', option: 'chore' },
  ];
  for (const c of cases) {
    await detail.getByTestId(c.picker).first().click();
    const search = page.locator('[data-autofocus][data-command-input]');
    await expect(search).toBeFocused();
    await page.keyboard.type(c.type);
    await expect(search).toHaveValue(c.type);
    await expect(page.getByRole('option', { name: c.option })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(search).toBeHidden();
    // Focus goes back to the picker's trigger.
    await expect(detail.getByTestId(c.picker).first()).toBeFocused();
  }

  // A list cell's picker too.
  await openList(page);
  await page.getByTestId('search').fill(title);
  await expect(page.getByTestId('issue-row')).toHaveCount(1);
  await row(page, key).getByTestId('priority-picker').click();
  await expect(page.locator('[data-autofocus][data-command-input]')).toBeFocused();
  await page.keyboard.type('Low');
  await page.keyboard.press('Enter');
  await expect(row(page, key).getByTestId('priority-picker')).toHaveAccessibleName(/Low/);
});

test('the create dialogs focus their name field', async ({ page }) => {
  await openList(page);
  await page.locator('body').click({ position: { x: 5, y: 400 } });
  await page.keyboard.press('c');
  const dialog = page.getByTestId('create-issue-dialog');
  await expect(dialog.getByTestId('create-title')).toBeFocused();
  await page.keyboard.type('Typed straight away');
  await expect(dialog.getByTestId('create-title')).toHaveValue('Typed straight away');
  // A picker inside the dialog takes focus while open, and gives it back to its trigger.
  await dialog.getByTestId('create-project').click();
  await expect(page.locator('[data-autofocus][data-command-input]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('create-project')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await page.getByTestId('new-project').click();
  await expect(page.getByTestId('project-name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('create-project-dialog')).toBeHidden();
  // Focus returns to the button that opened it.
  await expect(page.getByTestId('new-project')).toBeFocused();
});

test('fields revealed in an open panel take focus', async ({ page }) => {
  const key = await apiCreateIssue(page.request, { title: `Reveal ${Date.now()}` });
  await page.goto(`/i/${key}`);
  await page.getByTestId('add-link').click();
  await expect(page.getByTestId('link-target')).toBeFocused();

  await page.goto('/p/ENG');
  await page.getByTestId('view-menu').click();
  await page.getByTestId('view-save-as').click();
  await expect(page.getByTestId('view-name')).toBeFocused();
});
