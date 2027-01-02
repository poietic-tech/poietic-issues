/**
 * What somebody can ask to do in the tracker. `packages/core/src/access/actions.json` has the same actions, with the
 * facts that each one is asked with.
 */
export const ISSUES_ACTIONS = [
  'app.see_people',
  'app.create_project',
  'app.manage_users',
  'app.manage_webhooks',
  'project.view',
  'project.comment',
  'project.edit',
  'project.moderate',
  'project.configure',
  'project.share',
  'project.archive',
  'project.save_view',
  'issue.view',
  'issue.edit',
  'issue.purge',
  'comment.view',
  'comment.edit',
  'attachment.view',
  'attachment.delete',
  'saved_view.view',
  'saved_view.edit',
  'saved_view.delete_last_shared',
  'person.edit',
  'person.see_email',
] as const;

export type IssuesAction = (typeof ISSUES_ACTIONS)[number];
