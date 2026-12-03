import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDialect } from '@poietic-tech/issues-db/testing';
import { createTestContext, grant, type TestContext } from '../testing.ts';
import { listEvents } from './events.ts';
import { createIssueType, deleteIssueType, listIssueTypes } from './issue-types.ts';
import { createIssue } from './issues.ts';
import { createProject, getProject, updateProject } from './projects.ts';
import { issueInputJsonSchema } from './schema.ts';

let t: TestContext;
beforeAll(async () => {
  t = await createTestContext();
  await createProject(t.ctx, { key: 'DEF', name: 'Defaults' });
  await createProject(t.ctx, { key: 'DFO', name: 'Other' });
});
afterAll(() => t.destroy());

const typeId = async (name: string, project = 'DEF') =>
  (await listIssueTypes(t.ctx, project)).find((x) => x.name === name)!.id;

const projectChanges = async () =>
  (await listEvents(t.ctx, { types: ['project.updated'], limit: 1000 })).data.map(
    (e) => e.data.changes,
  );

describe(`default issue type (${testDialect()})`, () => {
  it('starts with none, so new issues have no type', async () => {
    expect((await getProject(t.ctx, 'DEF')).defaultTypeId).toBeNull();
    expect((await createIssue(t.ctx, 'DEF', { title: 'plain' })).typeId).toBeNull();
  });

  it('sets the default by name or id, records it, and gives it to issues created without a type', async () => {
    const task = await typeId('Task');
    const updated = await updateProject(t.ctx, 'DEF', { defaultType: 'task' });
    expect(updated.defaultTypeId).toBe(task);
    expect((await updateProject(t.ctx, 'DEF', { defaultType: task })).defaultTypeId).toBe(task);
    expect(await projectChanges()).toContainEqual({ defaultTypeId: { from: null, to: task } });

    expect((await createIssue(t.ctx, 'DEF', { title: 'defaulted' })).type?.name).toBe('Task');
    // An explicit type wins, and an explicit null is still "no type".
    expect((await createIssue(t.ctx, 'DEF', { title: 'bug', type: 'Bug' })).type?.name).toBe('Bug');
    expect((await createIssue(t.ctx, 'DEF', { title: 'none', type: null })).typeId).toBeNull();
    // Another project's default is its own.
    expect((await createIssue(t.ctx, 'DFO', { title: 'other' })).typeId).toBeNull();
  });

  it("refuses a type that is not one of the project's", async () => {
    const otherBug = await typeId('Bug', 'DFO');
    await expect(updateProject(t.ctx, 'DEF', { defaultType: otherBug })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(updateProject(t.ctx, 'DEF', { defaultType: 'Epic' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await getProject(t.ctx, 'DEF')).defaultTypeId).toBe(await typeId('Task'));
  });

  it('clears the default with null', async () => {
    expect((await updateProject(t.ctx, 'DEF', { defaultType: null })).defaultTypeId).toBeNull();
    expect((await createIssue(t.ctx, 'DEF', { title: 'cleared' })).typeId).toBeNull();
  });

  it('clears the default when its type is deleted, or moves it with the issues', async () => {
    const temp = await createIssueType(t.ctx, 'DEF', { name: 'Temp' });
    await updateProject(t.ctx, 'DEF', { defaultType: temp.id });
    await deleteIssueType(t.ctx, temp.id);
    expect((await getProject(t.ctx, 'DEF')).defaultTypeId).toBeNull();
    expect(await projectChanges()).toContainEqual({ defaultTypeId: { from: temp.id, to: null } });

    const temp2 = await createIssueType(t.ctx, 'DEF', { name: 'Temp2' });
    await updateProject(t.ctx, 'DEF', { defaultType: temp2.id });
    await deleteIssueType(t.ctx, temp2.id, { moveIssuesTo: 'Feature' });
    expect((await getProject(t.ctx, 'DEF')).defaultTypeId).toBe(await typeId('Feature'));

    // Deleting a type that is not the default leaves the default alone.
    const temp3 = await createIssueType(t.ctx, 'DEF', { name: 'Temp3' });
    await deleteIssueType(t.ctx, temp3.id);
    expect((await getProject(t.ctx, 'DEF')).defaultTypeId).toBe(await typeId('Feature'));
  });

  it('lets editors set the default, but not viewers', async () => {
    await grant(t, 'DEF', t.member, 'viewer');
    await expect(updateProject(t.member, 'DEF', { defaultType: 'Bug' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await grant(t, 'DEF', t.member, 'editor');
    expect((await updateProject(t.member, 'DEF', { defaultType: 'Bug' })).defaultTypeId).toBe(
      await typeId('Bug'),
    );
  });

  it('can be named when the project is created, from the types it starts with', async () => {
    const project = await createProject(t.ctx, {
      key: 'DFC',
      name: 'Created',
      defaultType: ' bug ',
    });
    const bug = await typeId('Bug', 'DFC');
    expect(project.defaultTypeId).toBe(bug);
    expect((await getProject(t.ctx, 'DFC')).defaultTypeId).toBe(bug);
    // `project.created` carries the default; no separate update is recorded.
    const events = (
      await listEvents(t.ctx, { types: ['project.created', 'project.updated'], limit: 1000 })
    ).data.filter((e) => e.projectId === project.id);
    expect(events.map((e) => e.type)).toEqual(['project.created']);
    expect(events[0]!.data).toMatchObject({ project: { defaultTypeId: bug } });
    expect((await createIssue(t.ctx, 'DFC', { title: 'defaulted' })).type?.name).toBe('Bug');

    // Null or omitted means none.
    expect(
      (await createProject(t.ctx, { key: 'DFN', name: 'None', defaultType: null })).defaultTypeId,
    ).toBeNull();
  });

  it('refuses a default type the new project will not have, and creates nothing', async () => {
    await expect(
      createProject(t.ctx, { key: 'DFX', name: 'Bad', defaultType: 'Epic' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // Another project's type id can't be a new project's default either.
    await expect(
      createProject(t.ctx, { key: 'DFX', name: 'Bad', defaultType: await typeId('Task') }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(getProject(t.ctx, 'DFX')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  type IssueSchema = {
    'x-default-type': string | null;
    create: { properties: { type: Record<string, unknown> } };
    update: { properties: { type: Record<string, unknown> } };
  };

  it('is advertised in the issue input schema for agents', async () => {
    await createProject(t.ctx, { key: 'DFS', name: 'Schema' });
    const none = (await issueInputJsonSchema(t.ctx, 'DFS')) as unknown as IssueSchema;
    expect(none['x-default-type']).toBeNull();
    expect(none.create.properties.type).not.toHaveProperty('default');

    await updateProject(t.ctx, 'DFS', { defaultType: 'feature' });
    const set = (await issueInputJsonSchema(t.ctx, 'DFS')) as unknown as IssueSchema;
    expect(set['x-default-type']).toBe('Feature');
    expect(set.create.properties.type.default).toBe('Feature');
    // Leaving `type` out of an update keeps the issue's type.
    expect(set.update.properties.type).not.toHaveProperty('default');
  });
});
