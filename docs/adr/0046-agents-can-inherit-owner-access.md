# 0046. An agent can opt in to its owner's project access

- **Status:** Accepted. Supersedes in part [0023](0023-agent-identities.md) ("project access does not follow
  automatically") and the rejected alternative "Grant agents their owner's groups" of
  [0031](0031-global-identity-local-access.md): both stay the default, and an agent can now be opted in.
- **Date:** 2026-12-06

## Context

An agent's project access comes only from its own memberships and its own groups' grants (ADR 0023, ADR 0031 layer
3). That keeps an agent scoped, but an agent a person drives on their own machine (the `Claude` identity) does the
person's work: it needs a membership on every private project the person works in, kept in step by hand, or it
answers "not found" where its owner can see. ADR 0031 rejected granting agents their owner's groups outright, because
every agent would get its owner's full reach.

## Decision

- **Per-agent opt-in.** `users.inherits_owner_access` (migration 0013, default false) is exposed as
  `User.inheritsOwnerAccess` and set with `PATCH /users/{user}` (`poietic-tech issues user edit <agent>
--inherit-owner-access` / `--no-inherit-owner-access`). The change is a `user.updated` event like other user edits.
- **Who decides.** The agent's owner or a global admin. Never the agent itself, even one acting for an admin, so an
  agent can't widen its own reach (`FORBIDDEN`). Turning it on for a human or an ownerless agent is
  `VALIDATION_FAILED`; turning it off is always allowed.
- **What is inherited: project access only.** A flagged agent's level on a project is the higher of its own level
  (as before) and its owner's: the owner's direct membership, the owner's group grants, the public floor, and `manage`
  on every project when the owner is a global admin. The owner's global admin role itself is not inherited: user
  management, webhooks, creating or archiving projects and permanent deletes still check the agent's own role.
- **One path.** `packages/core/src/access.ts` computes every project decision (`projectLevel`, `projectLevels`,
  `readableProjectIds`, `writableProjectIds`, so `whereReadable` and everything built on them) over a list of
  principals: the actor, plus the owner for a flagged agent. Each principal is resolved by `issuesPolicy` (ADR 0033)
  against the same grant rows, and the highest level wins, so the owner's admin role reaches `manage` through the
  policy's own admin bypass. The web app's `myAccess` comes from the same functions, and the issue input schema lists a
  flagged agent as assignable where its owner can write (by direct membership or admin role).
- **The owner must be active.** An inactive owner already stops the agent (ADR 0023); the inheritance query also
  requires both to be active.
- **The owner's groups come from their most recent web session** (`sessions.groups`, migration 0009), the only place
  the tracker stores a user's groups. The directory (ADR 0027) carries groups but they are not stored.

## Consequences

- An owner can give a personal agent their own reach in one step, and take it back in one step.
- **Limitation: owner groups are a snapshot.** They are as fresh as the owner's last web sign-in or session renewal
  here. An owner who only uses identity tokens, or whose sessions were all signed out, passes on no group grants (their
  direct memberships and admin role still count). Storing each user's groups from the directory refresh would remove
  this.
- A flagged agent costs one or two extra queries per access decision (the owner, then their latest session). Humans
  and unflagged agents cost nothing extra.
- A live event stream re-reads access on membership and grant events, and the agent's own `user.updated` (such as its
  flag changing) ends it as before. A change to the owner's role or activation reaches an open stream at its next
  access-changing event or reconnect.

## Alternatives considered

- **Inherit for every agent (ADR 0031's rejected alternative).** Still rejected: CI agents and other unattended
  identities stay scoped to what they were given.
- **Store the owner's level, or copy memberships to the agent.** Copies drift from the owner's access and need
  cleanup on every change; computing at decision time can't drift.
- **Inherit the owner's admin role too.** Rejected: an agent that could manage users or webhooks could widen its own
  or others' access.
- **Let the agent set its own flag.** Rejected: self-escalation.
