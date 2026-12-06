import { apiCreateIssue, choose, expect, openList, row, test } from './fixtures.ts';

test('signs in with the dev user picker', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/p/OPS');
  // OPS is private: signed out it reads as not found, with a way to sign in (ADR 0021).
  await expect(page.getByTestId('project-not-found')).toBeVisible();
  await page.getByTestId('project-not-found').getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/login\?next=/);
  await page.getByRole('button', { name: /Grace Hopper/ }).click();
  await expect(page).toHaveURL(/\/p\/OPS/);
  await expect(page.getByText('Grace Hopper')).toBeVisible();
});

test('creates an issue from the keyboard and opens it', async ({ page }) => {
  await openList(page);
  await page.keyboard.press('c');
  const dialog = page.getByTestId('create-issue-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('create-title').fill('Created in the browser');
  await dialog.getByRole('textbox', { name: '' }).last().fill('Some **markdown** body');
  await dialog.getByTestId('create-submit').click();
  await expect(dialog).toBeHidden();
  const created = page.getByTestId('issue-row').filter({ hasText: 'Created in the browser' });
  await expect(created).toBeVisible();
  await created.getByRole('button', { name: 'Created in the browser' }).click();
  const panel = page.getByTestId('peek-panel');
  await expect(panel.getByTestId('issue-title')).toHaveValue('Created in the browser');
  await expect(panel.getByTestId('description').locator('strong')).toHaveText('markdown');
  // Back closes the peek panel (shallow routing).
  await page.goBack();
  await expect(panel).toBeHidden();
});

test('edits title, description and properties', async ({ page }) => {
  const key = await apiCreateIssue(page.request, { title: 'Edit me' });
  await page.goto(`/i/${key}`);
  const detail = page.getByTestId('issue-detail');

  await detail.getByTestId('issue-title').fill('Edited title');
  await detail.getByTestId('issue-title').press('Enter');
  await detail.getByTestId('description').click();
  await detail.getByTestId('description-input').fill('Now with a description');
  await detail.getByTestId('description-save').click();
  await expect(detail.getByTestId('description')).toContainText('Now with a description');

  await detail.getByTestId('status-picker').click();
  await page.getByRole('option', { name: 'In Progress' }).click();
  await expect(detail.getByTestId('status-picker')).toContainText('In Progress');

  await detail.getByTestId('priority-picker').click();
  await page.getByRole('option', { name: 'Urgent' }).click();
  await detail.getByTestId('assignee-picker').click();
  await page.getByRole('option', { name: /Grace Hopper/ }).click();
  await detail.getByTestId('label-picker').click();
  await page.getByRole('option', { name: 'bug' }).click();
  await page.keyboard.press('Escape');

  // Persisted: reload and check.
  await page.reload();
  await expect(detail.getByTestId('issue-title')).toHaveValue('Edited title');
  await expect(detail.getByTestId('status-picker')).toContainText('In Progress');
  await expect(detail.getByTestId('priority-picker')).toContainText('Urgent');
  await expect(detail.getByTestId('assignee-picker')).toContainText('Grace Hopper');
  await expect(detail.getByTestId('label-picker')).toContainText('bug');
  await expect(detail.getByTestId('activity')).toContainText(
    'changed status from Todo to In Progress',
  );
});

test("names an agent's owner on its comments, activity, assignment and creation", async ({
  page,
}) => {
  // SSO provisions owned agents, which the e2e server lacks; patch one into the issue's responses instead.
  const key = await apiCreateIssue(page.request, {});
  const bot = {
    id: 'usr_01h455vb4pex5vsknk084sn02q',
    handle: 'ada-bot',
    name: 'Ada bot',
    kind: 'agent',
    avatarUrl: null,
    owner: { id: 'usr_01h455vb4pex5vsknk084sn02r', handle: 'ada' },
  };
  await page.route(`**/api/v1/issues/${key}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const issue = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...issue, creatorId: bot.id, creator: bot, assigneeId: bot.id, assignee: bot },
    });
  });
  await page.route(`**/api/v1/issues/${key}/comments**`, async (route) => {
    const now = new Date().toISOString();
    await route.fulfill({
      json: {
        data: [
          {
            id: 'cmt_01h455vb4pex5vsknk084sn02q',
            issueId: 'iss_01h455vb4pex5vsknk084sn02q',
            authorId: bot.id,
            author: bot,
            body: 'On it',
            createdAt: now,
            updatedAt: now,
            editedAt: null,
            deletedAt: null,
          },
        ],
        nextCursor: null,
      },
    });
  });
  await page.route(`**/api/v1/issues/${key}/activity**`, async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({
      json: { ...body, data: body.data.map((e: object) => ({ ...e, actor: bot })) },
    });
  });
  await page.goto(`/i/${key}`);
  const detail = page.getByTestId('issue-detail');
  await expect(page.getByTestId('comment').getByTestId('agent-note')).toHaveText(
    'agent · owned by @ada',
  );
  await expect(page.getByTestId('activity')).toContainText(
    'Ada bot · agent · owned by @ada created the issue',
  );
  await expect(detail.getByTestId('assignee-picker')).toContainText(
    'Ada bot · agent · owned by @ada',
  );
  await expect(detail.getByText('Ada bot · agent · owned by @ada ·')).toBeVisible();
});

test('comments on an issue', async ({ page }) => {
  const key = await apiCreateIssue(page.request, {});
  await page.goto(`/i/${key}`);
  await page.getByTestId('comment-input').fill('First comment with `code`');
  await page.getByTestId('comment-submit').click();
  const comment = page.getByTestId('comment');
  await expect(comment).toContainText('First comment with');
  await expect(comment.locator('code')).toHaveText('code');
  await comment.getByRole('button', { name: 'Edit' }).click();
  await comment.locator('textarea').fill('Edited comment');
  await comment.getByRole('button', { name: 'Save' }).click();
  await expect(comment).toContainText('Edited comment');
  await expect(comment).toContainText('edited');
});

test('links issues and shows both perspectives', async ({ page }) => {
  const blocker = await apiCreateIssue(page.request, { title: 'The blocker' });
  const blocked = await apiCreateIssue(page.request, { title: 'The blocked one' });
  await page.goto(`/i/${blocker}`);
  const links = page.getByTestId('links');
  await links.getByTestId('add-link').click();
  await choose(links, 'Relation', 'blocks');
  await links.getByTestId('link-target').fill(blocked);
  await links.getByRole('button', { name: 'Link', exact: true }).click();
  await expect(links).toContainText('blocks');
  await expect(links).toContainText('The blocked one');
  await links.getByRole('button', { name: /The blocked one/ }).click();
  await expect(page).toHaveURL(new RegExp(`/i/${blocked}$`));
  await expect(page.getByTestId('links')).toContainText('is blocked by');
  await expect(page.getByTestId('links')).toContainText('The blocker');
  // The link is stored from the blocker; removing it from the blocked side works too.
  await page.getByTestId('links').getByRole('button', { name: 'Remove link' }).click();
  await expect(page.getByTestId('links')).toContainText('No linked issues.');
});

test('adds sub-issues', async ({ page }) => {
  const parent = await apiCreateIssue(page.request, { title: 'Parent work' });
  await page.goto(`/i/${parent}`);
  await page.getByTestId('add-sub-issue').click();
  const dialog = page.getByTestId('create-issue-dialog');
  await expect(dialog).toContainText(`New sub-issue of ${parent}`);
  await dialog.getByTestId('create-title').fill('Child task');
  await dialog.getByTestId('create-submit').click();
  await expect(page.getByTestId('sub-issues')).toContainText('Child task');
  await expect(page.getByTestId('sub-issues')).toContainText('0/1');
});

test('filters the list and shares the filter in the URL', async ({ page }) => {
  await openList(page);
  await page.getByTestId('search').fill('Kanban');
  await expect(page.getByTestId('issue-row')).toHaveCount(1);
  await expect(page.getByTestId('view-modified')).toBeVisible();
  const shared = page.url();
  expect(shared).toContain('v=');
  const other = await page.context().newPage();
  await other.goto(shared);
  await expect(other.getByTestId('issue-row')).toHaveCount(1);
  await page.getByTestId('view-reset').click();
  await expect(page.getByTestId('issue-row').nth(1)).toBeVisible();
});

test('deletes to the trash and restores', async ({ page }) => {
  const key = await apiCreateIssue(page.request, { title: 'Trash candidate' });
  await openList(page);
  await expect(row(page, key)).toBeVisible();
  await page.goto(`/i/${key}`);
  await page.getByTestId('delete-issue').click();
  await expect(page.getByTestId('deleted-banner')).toBeVisible();
  await openList(page);
  await expect(row(page, key)).toHaveCount(0);
  await page.goto(`/i/${key}`);
  await page.getByTestId('restore-issue').click();
  await expect(page.getByTestId('deleted-banner')).toBeHidden();
  await openList(page);
  await expect(row(page, key)).toBeVisible();
});

test('a value set and cleared again in quick succession records no change (PIB-1)', async ({
  page,
}) => {
  const key = await apiCreateIssue(page.request, { title: 'Quick edits' });
  await page.goto(`/i/${key}`);
  const detail = page.getByTestId('issue-detail');
  const estimate = detail.getByLabel('Estimate');
  await estimate.fill('3');
  await estimate.press('Tab');
  await estimate.fill('');
  await estimate.press('Tab');
  // A later real change, so the activity has something to show once both have settled.
  await detail.getByTestId('priority-picker').click();
  await page.getByRole('option', { name: 'Urgent' }).click();
  await expect(detail.getByTestId('activity')).toContainText('Urgent');
  await page.reload();
  await expect(detail.getByTestId('activity')).toContainText('Urgent');
  await expect(detail.getByTestId('activity')).not.toContainText('estimate');
  await expect(estimate).toHaveValue('');
});

test('shows the reason given for a change', async ({ page }) => {
  await openList(page);
  const key = await apiCreateIssue(page.request, { title: 'Needs a reason' });
  const res = await page.request.patch(`/api/v1/issues/${key}`, {
    data: { priority: 1 },
    headers: {
      origin: `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}`,
      'x-change-reason': encodeURIComponent('raised — customer impact'),
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  await page.goto(`/i/${key}`);
  await expect(page.getByTestId('activity').getByTestId('change-reason')).toHaveText(
    '— raised — customer impact',
  );
});

test('resizes the peek panel by dragging its border, and remembers the width', async ({ page }) => {
  const key = await apiCreateIssue(page.request, { title: 'Resize the panel' });
  await openList(page);
  await row(page, key).getByRole('button', { name: 'Resize the panel' }).click();
  const panel = page.getByTestId('peek-panel');
  const handle = panel.getByTestId('peek-resize');
  await expect(panel).toBeVisible();
  const start = (await panel.boundingBox())!;
  expect(Math.round(start.width)).toBe(600);

  // Drag the left border 200px to the left: the panel grows by as much.
  const grip = (await handle.boundingBox())!;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(grip.x + grip.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 - 200, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(800);
  await expect(handle).toHaveAttribute('aria-valuenow', '800');

  // The keyboard moves it too, and the width survives a reload.
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await expect(handle).toHaveAttribute('aria-valuenow', '768');
  await page.reload();
  await row(page, key).getByRole('button', { name: 'Resize the panel' }).click();
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(768);

  // Double-clicking the border resets it.
  await handle.dblclick();
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(600);
});

test('the title edits in place: Escape reverts, and a live rename never overwrites typing', async ({
  page,
}) => {
  const key = await apiCreateIssue(page.request, { title: 'Original title' });
  await page.goto(`/i/${key}`);
  const title = page.getByTestId('issue-detail').getByTestId('issue-title');
  await expect(title).toHaveAttribute('title', 'Click to edit');

  await title.click();
  await title.press('End');
  await title.pressSequentially(' and more');
  await title.press('Escape');
  await expect(title).toHaveValue('Original title');
  await expect(title).not.toBeFocused();
  await expect(page).toHaveURL(new RegExp(`/i/${key}$`));

  // Someone else renames it while this tab is typing: the typing wins, and saves.
  await title.click();
  await title.fill('Typed here');
  const res = await page.request.patch(`/api/v1/issues/${key}`, {
    data: { title: 'Renamed elsewhere' },
    headers: { origin: `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}` },
  });
  expect(res.ok()).toBe(true);
  await expect(page.getByTestId('activity')).toContainText('Renamed elsewhere');
  await expect(title).toHaveValue('Typed here');
  await title.press('Enter');
  await page.reload();
  await expect(title).toHaveValue('Typed here');
});

test("new issues default to the project's repository, medium priority and the Task type", async ({
  page,
}) => {
  const headers = { origin: `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}` };
  // Sorts after ENG, which other tests expect to be the first project.
  const project = `ZD${Date.now().toString(36).toUpperCase().slice(-6)}`;
  const made = await page.request.post('/api/v1/projects', {
    data: { key: project, name: 'Defaults' },
    headers,
  });
  expect(made.ok(), await made.text()).toBe(true);
  const repo = await page.request.post(`/api/v1/projects/${project}/repos`, {
    data: { repo: 'acme/app' },
    headers,
  });
  expect(repo.ok(), await repo.text()).toBe(true);

  async function create(title: string, pick?: () => Promise<void>) {
    await page.goto(`/p/${project}`);
    await page
      .getByRole('button', { name: /^New issue/ })
      .first()
      .click();
    const dialog = page.getByTestId('create-issue-dialog');
    await dialog.getByTestId('create-title').fill(title);
    await pick?.();
    await dialog.getByTestId('create-submit').click();
    await expect(dialog).toBeHidden();
    const toast = page.getByText(new RegExp(`^Created ${project}-\\d+$`)).last();
    const key = (await toast.textContent())!.replace('Created ', '');
    const res = await page.request.get(`/api/v1/issues/${key}`);
    return (await res.json()) as {
      priority: number;
      repo: string | null;
      type: { name: string } | null;
    };
  }

  const dialog = page.getByTestId('create-issue-dialog');
  const defaulted = await create('Defaulted', async () => {
    await expect(dialog.getByTestId('create-type')).toContainText('Task');
    await expect(dialog.getByTestId('create-priority')).toContainText('Medium');
    await expect(dialog.getByTestId('create-repo')).toContainText('acme/app');
  });
  expect(defaulted).toMatchObject({ priority: 3, repo: 'acme/app', type: { name: 'Task' } });

  // Clearing a default sticks.
  const cleared = await create('Cleared', async () => {
    await dialog.getByTestId('create-type').click();
    await page.getByRole('option', { name: 'No type' }).click();
    await dialog.getByTestId('create-repo').click();
    await page.getByRole('option', { name: 'No repository' }).click();
    await dialog.getByTestId('create-priority').click();
    await page.getByRole('option', { name: 'No priority' }).click();
  });
  expect(cleared).toMatchObject({ priority: 0, repo: null, type: null });
});

test('changes the project while the create dialog is open', async ({ page }) => {
  const headers = { origin: `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}` };
  // Sorts after ENG, which other tests expect to be the first project.
  const project = `ZS${Date.now().toString(36).toUpperCase().slice(-6)}`;
  const made = await page.request.post('/api/v1/projects', {
    data: { key: project, name: 'Switch target' },
    headers,
  });
  expect(made.ok(), await made.text()).toBe(true);
  const patched = await page.request.patch(`/api/v1/projects/${project}`, {
    data: { defaultType: 'Bug' },
    headers,
  });
  expect(patched.ok(), await patched.text()).toBe(true);

  await openList(page);
  await page.keyboard.press('c');
  const dialog = page.getByTestId('create-issue-dialog');
  await expect(dialog.getByTestId('create-project')).toContainText('ENG');
  await dialog.getByTestId('create-title').fill('Moved before creating');
  await expect(dialog.getByTestId('create-type')).toContainText('Task');
  await dialog.getByRole('button', { name: 'Labels' }).click();
  await page.getByRole('option', { name: 'docs' }).click();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('button', { name: 'Labels' })).toContainText('docs');

  // The type was not picked, so the new project's default applies; ENG's label is dropped; the title stays.
  await dialog.getByTestId('create-project').click();
  await page.getByRole('option', { name: new RegExp(project) }).click();
  await expect(dialog.getByTestId('create-project')).toContainText(project);
  await expect(dialog.getByTestId('create-type')).toContainText('Bug');
  await expect(dialog.getByRole('button', { name: 'Labels' })).not.toContainText('docs');
  await expect(dialog.getByTestId('create-title')).toHaveValue('Moved before creating');

  // A picked type both projects have stays picked across a round trip.
  await dialog.getByTestId('create-type').click();
  await page.getByRole('option', { name: 'Feature' }).click();
  await dialog.getByTestId('create-project').click();
  await page.getByRole('option', { name: /^ENG/ }).click();
  await expect(dialog.getByTestId('create-project')).toContainText('ENG');
  await expect(dialog.getByTestId('create-type')).toContainText('Feature');
  await dialog.getByTestId('create-project').click();
  await page.getByRole('option', { name: new RegExp(project) }).click();
  await expect(dialog.getByTestId('create-type')).toContainText('Feature');

  await dialog.getByTestId('create-submit').click();
  await expect(dialog).toBeHidden();
  const toast = page.getByText(new RegExp(`^Created ${project}-\\d+$`)).last();
  const key = (await toast.textContent())!.replace('Created ', '');
  const issue = (await (await page.request.get(`/api/v1/issues/${key}`)).json()) as {
    title: string;
    type: { name: string } | null;
    labels: unknown[];
  };
  expect(issue).toMatchObject({
    title: 'Moved before creating',
    type: { name: 'Feature' },
    labels: [],
  });
});

test('the peek panel closes in one step after showing several issues', async ({ page }) => {
  const tag = `Peek close ${Date.now()}`;
  const first = await apiCreateIssue(page.request, { title: `${tag} first` });
  const second = await apiCreateIssue(page.request, { title: `${tag} second` });
  const panel = page.getByTestId('peek-panel');
  const title = panel.getByTestId('issue-title');

  for (const path of ['/p/ENG', `/issues?q=${encodeURIComponent(tag)}`]) {
    await page.goto(path);
    if (path === '/p/ENG') {
      // The search reaches the URL after a debounce, and that navigation resets page state: let it land first.
      await page.getByTestId('search').fill(tag);
      await expect(page).toHaveURL(/[?&]v=/);
    }
    await expect(page.getByTestId('issue-count')).toHaveText('2 issues');
    await row(page, first)
      .getByRole('button', { name: `${tag} first` })
      .click();
    await expect(title).toHaveValue(`${tag} first`);
    await row(page, second)
      .getByRole('button', { name: `${tag} second` })
      .click();
    await expect(title).toHaveValue(`${tag} second`);

    // The close button closes the panel, not step back to the issue it showed before.
    await panel.getByRole('button', { name: 'Close' }).first().click();
    await expect(panel).toBeHidden();
    await expect(row(page, first)).toBeVisible();

    // So does Back, after switching issues.
    await row(page, first)
      .getByRole('button', { name: `${tag} first` })
      .click();
    await row(page, second)
      .getByRole('button', { name: `${tag} second` })
      .click();
    await expect(title).toHaveValue(`${tag} second`);
    await page.goBack();
    await expect(panel).toBeHidden();
  }
});

test('a label typed in the issue labels picker can be created and applied (#97)', async ({
  page,
}) => {
  const key = await apiCreateIssue(page.request, { title: 'Needs a new label' });
  const name = `fresh-${Date.now().toString(36)}`;
  await page.goto(`/i/${key}`);
  const detail = page.getByTestId('issue-detail');
  await detail.getByTestId('label-picker').click();

  // An existing label, typed in another case, is not offered for creation.
  await page.getByPlaceholder('Labels…').fill('BUG');
  await expect(page.getByRole('option', { name: 'bug' })).toBeVisible();
  await expect(page.getByTestId('label-picker-create')).toHaveCount(0);

  await page.getByPlaceholder('Labels…').fill(name);
  await expect(page.getByTestId('label-picker-create')).toHaveText(`Create label “${name}”`);
  await page.keyboard.press('Enter');
  await expect(detail.getByTestId('label-picker')).toContainText(name);
  // The picker stays open with the search cleared and the new label listed.
  await expect(page.getByPlaceholder('Labels…')).toHaveValue('');
  await expect(page.getByRole('option', { name })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.reload();
  await expect(detail.getByTestId('label-picker')).toContainText(name);
  const res = await page.request.get('/api/v1/projects/ENG/labels');
  const labels = ((await res.json()) as { data: { name: string; color: string }[] }).data;
  expect(labels.find((l) => l.name === name)?.color).toMatch(/^#[0-9a-f]{6}$/);
});

test('Enter creates the typed label even when it partly matches an existing one (#97)', async ({
  page,
}) => {
  const key = await apiCreateIssue(page.request, { title: 'Partial label match' });
  const name = `part-${Date.now().toString(36)}`;
  const longer = `${name}-longer`;
  expect(
    (await page.request.post('/api/v1/projects/ENG/labels', { data: { name: longer } })).ok(),
  ).toBe(true);
  await page.goto(`/i/${key}`);
  const detail = page.getByTestId('issue-detail');
  await detail.getByTestId('label-picker').click();
  await page.getByPlaceholder('Labels…').fill(name);
  // The existing label still matches, but the create option comes first and is highlighted.
  await expect(page.getByRole('option', { name: longer })).toBeVisible();
  await expect(page.getByTestId('label-picker-create')).toHaveAttribute('data-selected');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => {
      const res = await page.request.get(`/api/v1/issues/${key}`);
      return ((await res.json()) as { labels: { name: string }[] }).labels.map((l) => l.name);
    })
    .toEqual([name]);
  // The arrow keys still reach the partial match.
  await page.getByPlaceholder('Labels…').fill(name.slice(0, -1));
  await expect(page.getByRole('option', { name: longer })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('label-picker-create')).not.toHaveAttribute('data-selected');
});

test('the create dialog creates a typed label in the chosen project (#97)', async ({ page }) => {
  const headers = { origin: `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}` };
  // Sorts after ENG, which other tests expect to be the first project.
  const project = `ZL${Date.now().toString(36).toUpperCase().slice(-6)}`;
  const made = await page.request.post('/api/v1/projects', {
    data: { key: project, name: 'Label target' },
    headers,
  });
  expect(made.ok(), await made.text()).toBe(true);
  const name = `dialog-${Date.now().toString(36)}`;
  const title = `Labelled on create ${name}`;

  await openList(page);
  await page.keyboard.press('c');
  const dialog = page.getByTestId('create-issue-dialog');
  await dialog.getByTestId('create-project').click();
  await page.getByRole('option', { name: new RegExp(project) }).click();
  await expect(dialog.getByTestId('create-project')).toContainText(project);
  await dialog.getByTestId('create-title').fill(title);
  await dialog.getByTestId('create-labels').click();
  await page.locator('[data-command-input]').fill(name);
  await page.getByTestId('create-labels-create').click();
  await expect(dialog.getByTestId('create-labels')).toContainText(name);
  await page.keyboard.press('Escape');
  await dialog.getByTestId('create-submit').click();
  await expect(dialog).toBeHidden();

  // The label belongs to the picked project (not the page's), and the new issue carries it.
  const labelNames = async (key: string) =>
    (
      (await (await page.request.get(`/api/v1/projects/${key}/labels`)).json()) as {
        data: { name: string }[];
      }
    ).data.map((l) => l.name);
  expect(await labelNames(project)).toContain(name);
  expect(await labelNames('ENG')).not.toContain(name);
  const issues = (await (await page.request.get(`/api/v1/projects/${project}/issues`)).json()) as {
    data: { title: string; labels: { name: string }[] }[];
  };
  expect(issues.data.find((i) => i.title === title)?.labels.map((l) => l.name)).toEqual([name]);
});
