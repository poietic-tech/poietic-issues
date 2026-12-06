import { matchesFilter } from '@poietic-tech/issues-schema';
import { describe, expect, it } from 'vitest';
import type { Issue } from './api.ts';
import {
  globalQuery,
  globalStateParams,
  globalViewConfig,
  inProjects,
  parseGlobalState,
} from './global-view.ts';
import { groupIssues } from './grouping.ts';
import type { ProjectData } from './project-data.svelte.ts';

const issue = (key: string, category: string, extra: Partial<Issue> = {}) =>
  ({
    id: `iss_${key}`,
    key,
    title: key,
    statusId: 'sts',
    status: { id: 'sts', name: category, category, color: '#000' },
    priority: 0,
    assigneeId: null,
    ...extra,
  }) as unknown as Issue;

describe('global view state', () => {
  it('defaults to open issues grouped by project, with an empty query string', () => {
    const state = parseGlobalState(new URLSearchParams());
    expect(state).toEqual({
      scope: 'open',
      text: '',
      assignees: [],
      priorities: [],
      projects: [],
      groupBy: 'project',
      negated: [],
    });
    expect(globalStateParams(state).toString()).toBe('');
  });

  it('round-trips through the URL and ignores values it does not know', () => {
    const params = new URLSearchParams(
      'state=closed&q=crash&assignee=usr_1,none&priority=1,9,x&project=eng,ops&group=priority&not=project,bogus',
    );
    const state = parseGlobalState(params);
    expect(state).toEqual({
      scope: 'closed',
      text: 'crash',
      assignees: ['usr_1', null],
      priorities: [1],
      projects: ['ENG', 'OPS'],
      groupBy: 'priority',
      negated: ['project'],
    });
    expect(parseGlobalState(globalStateParams(state))).toEqual(state);
    expect(parseGlobalState(new URLSearchParams('state=bogus&group=status')).scope).toBe('open');
    expect(parseGlobalState(new URLSearchParams('group=status')).groupBy).toBe('project');
  });

  it('builds a server filter whose live semantics keep open issues only', () => {
    const query = globalQuery(parseGlobalState(new URLSearchParams()));
    const matches = (i: Issue) => matchesFilter(i as never, query.filter, { meId: null });
    expect(matches(issue('A-1', 'started'))).toBe(true);
    expect(matches(issue('A-2', 'backlog'))).toBe(true);
    expect(matches(issue('A-3', 'completed'))).toBe(false);
    expect(matches(issue('A-4', 'canceled'))).toBe(false);

    const all = globalQuery(parseGlobalState(new URLSearchParams('state=all&q=x&priority=2')));
    expect(all.filter.conditions).toEqual([
      { field: 'text', op: 'contains', value: 'x' },
      { field: 'priority', op: 'in', value: [2] },
    ]);
    const not = globalQuery(parseGlobalState(new URLSearchParams('assignee=none&not=assignee')));
    expect(not.filter.conditions.at(-1)).toEqual({ field: 'assignee', op: 'nin', value: [null] });
    // A negation without values is dropped from the URL.
    expect(
      globalStateParams(parseGlobalState(new URLSearchParams('not=priority'))).toString(),
    ).toBe('');
  });

  it('narrows to chosen projects and groups by project key', () => {
    const issues = [
      issue('OPS-1', 'started'),
      issue('ENG-2', 'started'),
      issue('ENG-1', 'started'),
    ];
    expect(inProjects(issues, []).length).toBe(3);
    expect(inProjects(issues, ['ENG']).map((i) => i.key)).toEqual(['ENG-2', 'ENG-1']);
    expect(inProjects(issues, ['ENG'], true).map((i) => i.key)).toEqual(['OPS-1']);

    const config = globalViewConfig('project');
    expect(config.list.groupBy).toBe('project');
    expect(config.list.columns[0]).toEqual({ field: 'key' });
    expect(globalViewConfig('none').list.groupBy).toBeNull();

    const groups = groupIssues(issues, 'project', { users: [] } as unknown as ProjectData, false);
    expect(groups.map((g) => [g.label, g.issues.map((i) => i.key)])).toEqual([
      ['ENG', ['ENG-2', 'ENG-1']],
      ['OPS', ['OPS-1']],
    ]);
  });

  it('groups types by name across projects, no type first', () => {
    const type = (id: string, name: string, color = '#f00') => ({
      typeId: id,
      type: { id, name, color },
    });
    const issues = [
      issue('ENG-1', 'started', type('ityp_eng_bug', 'Bug')),
      issue('OPS-1', 'started', type('ityp_ops_bug', 'bug', '#0f0')),
      issue('ENG-2', 'started', type('ityp_eng_feat', 'Feature')),
      issue('OPS-2', 'started', { typeId: null, type: null }),
    ];
    expect(parseGlobalState(new URLSearchParams('group=type')).groupBy).toBe('type');
    expect(globalViewConfig('type').list.groupBy).toBe('type');
    const groups = groupIssues(issues, 'type', { users: [] } as unknown as ProjectData, false);
    expect(groups.map((g) => [g.label, g.issues.map((i) => i.key)])).toEqual([
      ['No type', ['OPS-2']],
      ['Bug', ['ENG-1', 'OPS-1']],
      ['Feature', ['ENG-2']],
    ]);
    expect(groups[1]!.header).toEqual({ kind: 'option', label: 'Bug', color: '#f00' });
  });

  it("groups a project's list by its own types, in their order", () => {
    const project = {
      key: 'ENG',
      users: [],
      issueTypes: [
        { id: 'ityp_feat', name: 'Feature', color: '#00f' },
        { id: 'ityp_bug', name: 'Bug', color: '#f00' },
      ],
    } as unknown as ProjectData;
    const issues = [
      issue('ENG-1', 'started', { typeId: 'ityp_bug', type: project.issueTypes[1] }),
      issue('ENG-2', 'started', { typeId: null, type: null }),
    ];
    expect(groupIssues(issues, 'type', project, true).map((g) => g.label)).toEqual([
      'No type',
      'Feature',
      'Bug',
    ]);
  });
});
