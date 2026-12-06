import type { Page } from '@playwright/test';
import { apiCreateIssue, createdKey, expect, openList, test } from './fixtures.ts';

/**
 * Issue traceability on creation (#106): the new issue opens when the dialog closes, and with "Create more" on the
 * dialog and the toast link it.
 */

function dialogOf(page: Page) {
  return page.getByTestId('create-issue-dialog');
}

/**
 * Types a title into the open create dialog (its field has the caret, ADR 0044), submits it and returns the new
 * issue's key from the toast that links it.
 */
async function create(page: Page, title: string): Promise<string> {
  const dialog = dialogOf(page);
  await expect(dialog.getByTestId('create-title')).toBeFocused();
  await page.keyboard.type(title);
  await dialog.getByTestId('create-submit').click();
  return createdKey(page, title);
}

test('closing after create opens the new issue in the list peek panel', async ({ page }) => {
  await openList(page);
  await page.keyboard.press('c');
  const key = await create(page, 'Opened after create');
  await expect(dialogOf(page)).toBeHidden();
  const panel = page.getByTestId('peek-panel');
  await expect(panel.getByTestId('issue-title')).toHaveValue('Opened after create');
  await expect(page).toHaveURL(/\/p\/ENG$/);

  // The toast links the issue by key and title.
  const link = page.getByTestId('toast-link').filter({ hasText: 'Opened after create' });
  await expect(link).toHaveText(`${key} Opened after create`);
  await expect(link).toHaveAttribute('href', `/i/${key}`);

  // Focus is on the page, so issue shortcuts work on the new issue straight away.
  await page.keyboard.press('p');
  await page.keyboard.type('High');
  await page.keyboard.press('Enter');
  await expect(page.getByText(`${key}: Priority → High`)).toBeVisible();
});

test('closing after create opens the new issue in the board peek panel', async ({ page }) => {
  await page.goto('/p/ENG/board');
  await expect(page.getByTestId('issue-card').first()).toBeVisible();
  await page.keyboard.press('c');
  await create(page, 'Opened from the board');
  await expect(dialogOf(page)).toBeHidden();
  await expect(page.getByTestId('peek-panel').getByTestId('issue-title')).toHaveValue(
    'Opened from the board',
  );
  await expect(page).toHaveURL(/\/p\/ENG\/board$/);
});

test('closing after create opens the new issue in the All issues peek panel', async ({ page }) => {
  await page.goto('/issues');
  await expect(page.getByTestId('issue-row').first()).toBeVisible();
  await page.keyboard.press('c');
  await create(page, 'Opened from all issues');
  await expect(dialogOf(page)).toBeHidden();
  await expect(page.getByTestId('peek-panel').getByTestId('issue-title')).toHaveValue(
    'Opened from all issues',
  );
  await expect(page).toHaveURL(/\/issues$/);
});

test('closing after create on an issue page goes to the new issue page', async ({ page }) => {
  const other = await apiCreateIssue(page.request, { title: 'Being read' });
  await page.goto(`/i/${other}`);
  await expect(page.getByTestId('issue-detail')).toBeVisible();
  await page.keyboard.press('c');
  const key = await create(page, 'Opened as a page');
  await expect(dialogOf(page)).toBeHidden();
  expect(key).not.toBe(other);
  await expect(page).toHaveURL(new RegExp(`/i/${key}$`));
  await expect(page.getByTestId('issue-detail').getByTestId('issue-title')).toHaveValue(
    'Opened as a page',
  );
});

test('a new sub-issue leaves its parent open and is linked from the toast', async ({ page }) => {
  const parent = await apiCreateIssue(page.request, { title: 'Parent of a linked child' });
  await page.goto(`/i/${parent}`);
  await page.getByTestId('add-sub-issue').click();
  const key = await create(page, 'Linked child');
  await expect(dialogOf(page)).toBeHidden();
  // Still on the parent, which lists the new sub-issue.
  await expect(page).toHaveURL(new RegExp(`/i/${parent}$`));
  await expect(page.getByTestId('sub-issues')).toContainText('Linked child');

  await page.getByTestId('toast-link').filter({ hasText: 'Linked child' }).click();
  await expect(page).toHaveURL(new RegExp(`/i/${key}$`));
  await expect(page.getByTestId('issue-title')).toHaveValue('Linked child');
});

test('a new sub-issue from the peek panel keeps the parent in the panel', async ({ page }) => {
  const parent = await apiCreateIssue(page.request, { title: 'Peeked parent' });
  await openList(page);
  await page.locator(`[data-testid="issue-row"][data-key="${parent}"]`).click();
  const panel = page.getByTestId('peek-panel');
  await expect(panel.getByTestId('issue-title')).toHaveValue('Peeked parent');
  await panel.getByTestId('add-sub-issue').click();
  await create(page, 'Peeked child');
  await expect(dialogOf(page)).toBeHidden();
  await expect(panel.getByTestId('sub-issues')).toContainText('Peeked child');
  await expect(panel.getByTestId('issue-title')).toHaveValue('Peeked parent');

  // The toast link shows the child in the panel.
  await page.getByTestId('toast-link').filter({ hasText: 'Peeked child' }).click();
  await expect(panel.getByTestId('issue-title')).toHaveValue('Peeked child');
});

test('create more links each new issue and keeps the caret in the title', async ({ page }) => {
  await openList(page);
  await page.keyboard.press('c');
  const dialog = dialogOf(page);
  await dialog.getByLabel('Create more').check();
  await dialog.getByTestId('create-title').focus();

  const first = await create(page, 'First of several');
  const last = dialog.getByTestId('create-last');
  await expect(last).toHaveText(`Created ${first} First of several`);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('create-title')).toBeFocused();
  await expect(dialog.getByTestId('create-title')).toHaveValue('');
  await expect(page.getByTestId('peek-panel')).toBeHidden();

  // The next create replaces the link.
  const second = await create(page, 'Second of several');
  expect(second).not.toBe(first);
  await expect(last).toHaveText(`Created ${second} Second of several`);
  const link = last.getByRole('link', { name: `${second} Second of several` });
  await expect(link).toHaveAttribute('href', `/i/${second}`);

  // The link is reachable from the keyboard inside the dialog; Enter closes it and peeks the issue.
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('peek-panel').getByTestId('issue-title')).toHaveValue(
    'Second of several',
  );
  await expect(page).toHaveURL(/\/p\/ENG$/);
});

test('create more: the toast link closes the dialog and opens the issue', async ({ page }) => {
  const other = await apiCreateIssue(page.request, { title: 'Page under the dialog' });
  await page.goto(`/i/${other}`);
  await expect(page.getByTestId('issue-detail')).toBeVisible();
  await page.keyboard.press('c');
  const dialog = dialogOf(page);
  await dialog.getByLabel('Create more').check();
  await dialog.getByTestId('create-title').focus();
  const key = await create(page, 'Toast linked');
  await expect(dialog.getByTestId('create-last')).toContainText(key);

  await page.getByTestId('toast-link').filter({ hasText: 'Toast linked' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/i/${key}$`));
  await expect(page.getByTestId('issue-title')).toHaveValue('Toast linked');
});
