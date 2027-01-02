import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDialect } from '@poietic-tech/issues-db/testing';
import {
  type ActorName,
  ACTORS,
  OK,
  OPERATIONS,
  type Visibility,
  type World,
} from './access-matrix.operations.ts';
import { ANONYMOUS_ACTOR, type ServiceContext, withActor } from './context.ts';
import { createComment } from './services/comments.ts';
import { createCustomField } from './services/custom-fields.ts';
import { createIssue } from './services/issues.ts';
import { createLink } from './services/links.ts';
import { removeMember } from './services/members.ts';
import { createProject } from './services/projects.ts';
import { createUser } from './services/users.ts';
import { createTestContext, grant, type TestContext } from './testing.ts';

describe(`access matrix (${testDialect()})`, () => {
  let t: TestContext;
  let cells = 0;

  beforeAll(async () => {
    t = await createTestContext();
    // Not a member of any matrix project: the target of "add member".
    await createUser(t.ctx, { handle: 'newcomer', name: 'Newcomer' });
  });
  afterAll(() => t.destroy());

  /** Builds a fresh project with its fixed data, and returns the acting context for `actor` on it. */
  async function cell(visibility: Visibility, actor: ActorName) {
    const key = `M${cells++}`;
    await createProject(t.ctx, { key, name: key, visibility });
    // `agent` authors the comment, so it is always someone else's from the acting user's point of view.
    await grant(t, key, t.agent, 'editor');
    const issue = await createIssue(t.ctx, key, { title: 'one' });
    const otherIssue = await createIssue(t.ctx, key, { title: 'two' });
    const comment = await createComment(t.agent, issue.key, { body: 'by the agent' });
    const link = await createLink(t.ctx, issue.key, { type: 'relates', target: otherIssue.key });
    const field = await createCustomField(t.ctx, key, { key: 'tier', name: 'Tier', type: 'text' });
    const world: World = {
      key,
      issue: issue.key,
      commentId: comment.id,
      linkId: link.id,
      fieldId: field.id,
      visibility,
    };

    let ctx: ServiceContext;
    switch (actor) {
      case 'admin':
        ctx = t.ctx;
        break;
      case 'anonymous':
        ctx = withActor(t.ctx, ANONYMOUS_ACTOR);
        break;
      case 'manager':
      case 'editor':
      case 'viewer':
        await grant(t, key, t.member, actor);
        ctx = t.member;
        break;
      case 'removed':
        await grant(t, key, t.member, 'manager');
        await removeMember(t.ctx, key, '@member');
        ctx = t.member;
        break;
      case 'nonMember':
        ctx = t.member;
        break;
    }
    return { ctx, world };
  }

  describe.each(OPERATIONS)('$name', (op) => {
    for (const visibility of ['public', 'private'] as const) {
      it.each(ACTORS.map((actor, i) => [actor, op[visibility][i]!] as const))(
        `${visibility}: %s -> %s`,
        async (actor, expected) => {
          const { ctx, world } = await cell(visibility, actor);
          const attempt = op.run(ctx, world);
          if (expected === OK) await op.effect(t.ctx, world, await attempt);
          else await expect(attempt).rejects.toMatchObject({ code: expected });
        },
      );
    }
  });
});
