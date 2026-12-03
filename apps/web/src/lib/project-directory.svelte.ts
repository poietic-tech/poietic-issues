import { issueKeyTooltip, projectTooltip, type ProjectInfo } from './tooltips.ts';

/**
 * The projects the viewer can see, by key, for tooltips on project and issue keys anywhere in the app. The app
 * layout fills it from the projects query; reading it is reactive, so tooltips update when a project is renamed.
 */
let byKey = $state<Record<string, ProjectInfo>>({});

export function setProjectDirectory(projects: readonly (ProjectInfo & { key: string })[]) {
  byKey = Object.fromEntries(
    projects.map((p) => [p.key, { name: p.name, description: p.description }]),
  );
}

/** Tooltip for a project key (`ENG`): its name and description. */
export function projectTip(key: string): string {
  return projectTooltip(key, byKey[key]);
}

/** Tooltip for an issue key (`ENG-42`): its project's name and the issue's title. */
export function issueTip(key: string, title?: string): string {
  return issueKeyTooltip(key, title, byKey[key.split('-')[0]!]);
}
