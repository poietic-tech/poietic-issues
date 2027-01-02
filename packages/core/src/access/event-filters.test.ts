import { createTestDb, type TestDb, testDialect } from '@poietic-tech/issues-db/testing';
import { EVENT_DATA_SCHEMAS, EVENT_TYPES, type TrackerEvent } from '@poietic-tech/issues-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContext, type ServiceContext, SYSTEM_ACTOR } from '../context.ts';
import {
  ContentRulesMemo,
  type EventFilterOptions,
  type EventFilters,
  eventFilters,
  filterEventsForViewer,
  listEvents,
  type ListEventsInput,
} from '../services/events.ts';
import { countQueries } from '../testing.ts';
import { createEventWorld, EVENTS, type Shown, VIEWERS, whoGetsWhat } from './event-world.ts';
import recorded from './event-filters.fixture.json' with { type: 'json' };

/**
 * `event-filters.fixture.json` says who gets what of each event in `event-world.ts`. It was recorded at 3469a38, before
 * the event log asked for actions: `filterEventsForViewer` of that commit, which went by `readableProjectIds` and
 * `writableProjectIds`, ran for each viewer on all the events, and `whoGetsWhat` wrote down the result. SQLite and
 * Postgres gave the same, and so did `listEvents`. `log` is without tombstones. `live` is with them, and has only the
 * events for which that makes a difference.
 *
 * So it says what was right before, and is never recorded again from the code that it tests. A new type of event gets its
 * cases in `event-world.ts`, and its lines in the fixture are written by hand.
 */
const fixture = recorded as { log: Shown; live: Shown };

let db: TestDb;
let all: TrackerEvent[];
beforeAll(async () => {
  db = await createTestDb();
  await createEventWorld(db);
  all = (await listEvents(createContext(db, SYSTEM_ACTOR), { limit: 1000 })).data;
});
afterAll(() => db.destroy());

const as = (viewer: string) => createContext(db, VIEWERS[viewer]!.actor);

describe('the recorded events', () => {
  it('have every type that there is, and are all in the fixture', () => {
    expect(Object.keys(fixture.log)).toEqual(Object.keys(EVENTS));
    const types = new Set(Object.keys(fixture.log).map((name) => EVENTS[name]!.type));
    expect(EVENT_TYPES.filter((type) => !types.has(type))).toEqual([]);
    const viewers = Object.keys(VIEWERS).sort();
    for (const gets of Object.values(fixture.log))
      expect(Object.keys(gets).join(' ').split(' ').sort()).toEqual(viewers);
  });

  it('look like those that the services write', () => {
    for (const [name, { type, data, malformed }] of Object.entries(EVENTS))
      if (!malformed)
        expect(EVENT_DATA_SCHEMAS[type].safeParse(data), name).toMatchObject({ success: true });
  });
});

describe(`who gets what of an event (${testDialect()})`, () => {
  const everybody = async (show: (ctx: ServiceContext) => Promise<TrackerEvent[]>) => {
    const shown: Record<string, TrackerEvent[]> = {};
    for (const viewer of Object.keys(VIEWERS)) {
      shown[viewer] = await show(as(viewer));
      const seqs = shown[viewer].map((e) => e.seq);
      expect(seqs, viewer).toEqual([...seqs].sort((a, b) => a - b));
    }
    return whoGetsWhat(all, shown);
  };
  const live: Shown = { ...fixture.log, ...fixture.live };

  it.each([
    ['in the log', {}, fixture.log],
    ['in a live stream', { tombstones: true }, live],
    ['with a memo', { tombstones: true, memo: new ContentRulesMemo() }, live],
  ] as [string, EventFilterOptions, Shown][])('is as it was recorded, %s', async (_, more, was) => {
    expect(
      await everybody(async (ctx) =>
        filterEventsForViewer(ctx, all, { ...more, filters: await eventFilters(ctx) }),
      ),
    ).toEqual(was);
  });

  it('is the same when the log is read, and when an event comes alone', async () => {
    for (const [tombstones, was] of [
      [false, fixture.log],
      [true, live],
    ] as const) {
      expect(
        await everybody(
          async (ctx) => (await listEvents(ctx, { limit: 1000 }, { tombstones })).data,
        ),
      ).toEqual(was);
      expect(
        await everybody(async (ctx) => {
          const filters = await eventFilters(ctx);
          const one = (e: TrackerEvent) => filterEventsForViewer(ctx, [e], { filters, tombstones });
          return (await Promise.all(all.map(one))).flat();
        }),
      ).toEqual(was);
    }
  });
});

describe(`filters for events (${testDialect()})`, () => {
  const pub = { in: ['prj_pub'] };
  const live = { fact: 'deleted', is: false };
  const named = (events: TrackerEvent[]) =>
    events.map((e) => Object.keys(EVENTS)[Number(e.id.slice('evt_'.length))]!);

  it('are asked for by action', async () => {
    const { permissions } = as('editsOne');
    expect(await eventFilters(as('editsOne'))).toEqual({
      project: await permissions.filter('project.view'),
      write: await permissions.filter('project.edit'),
      issue: await permissions.filter('issue.view'),
      comment: await permissions.filter('comment.view'),
      attachment: await permissions.filter('attachment.view'),
    });
  });

  /** What a page costs for a viewer, and how many events are on it. */
  async function page(viewer: string, input: ListEventsInput) {
    const { db: counted, queries } = countQueries(db);
    const { data } = await listEvents(createContext(counted, VIEWERS[viewer]!.actor), input);
    return { queries: queries(), events: data.length };
  }

  // In one project, so that the viewer sees either all there is in it or not, and of one kind, which needs the same
  // lookups for each event.
  it.each([
    ['issue.', 'prj_pub'],
    ['comment.', 'prj_pub'],
    ['attachment.', 'prj_pub'],
    ['link.', 'prj_pub'],
    ['project.', 'prj_pub'],
    ['user.', undefined],
  ])('cost the same number of queries for one event and for many: %s', async (kind, project) => {
    const types = EVENT_TYPES.filter((type) => type.startsWith(kind));
    for (const viewer of Object.keys(VIEWERS)) {
      const one = await page(viewer, { types, project, limit: 1 });
      const many = await page(viewer, { types, project, limit: 1000 });
      expect(many.queries, viewer).toBe(one.queries);
      const none = kind === 'user.' && viewer === 'anonymous';
      expect(one.events, viewer).toBe(none ? 0 : 1);
      if (!none) expect(many.events, viewer).toBeGreaterThan(1);
    }
  });

  it('cost no more for all events than a lookup for each kind of thing', async () => {
    for (const viewer of Object.keys(VIEWERS)) {
      // The page, a lookup each for issues, comments and attachments, and what the caller's access is read from.
      const access = VIEWERS[viewer]!.actor.kind === 'agent' ? 12 : 8;
      expect((await page(viewer, { limit: 1000 })).queries, viewer).toBeLessThanOrEqual(4 + access);
    }
  });

  // No rules of today are like these: each time, all of `pub` is open to somebody but for one thing.
  it.each([
    ['write', false, 'attachment.created, deleted'],
    ['issue', { all: [pub, live] }, 'issue.created, trashed'],
    ['comment', { all: [pub, { fact: 'removed', is: false }] }, 'comment.created, removed'],
    [
      'attachment',
      { all: [pub, { fact: 'on_removed_comment', is: false }] },
      'attachment.created, onRemoved',
    ],
  ] as const)('each hide something by themselves: %s', async (which, filter, name) => {
    const open = { project: pub, write: pub, issue: pub, comment: pub, attachment: pub };
    const shownOf = async (filters: EventFilters) => {
      const shown = await filterEventsForViewer(as('editor'), all, { filters });
      const event = shown.find((e) => named([e])[0] === `pub: ${name}`);
      // A comment that is hidden keeps its place, without the text.
      return (event?.data.comment as { body: string } | undefined)?.body !== '' && !!event;
    };
    expect(await shownOf(open)).toBe(true);
    expect(await shownOf({ ...open, [which]: filter } as EventFilters)).toBe(false);
  });

  it('judge a comment by its author, and share nothing with other filters', async () => {
    const own = (id: string) => ({
      project: pub,
      write: false as const,
      issue: { all: [pub, live] },
      comment: { all: [pub, { person: 'author', oneOf: [id] }] },
      attachment: false as const,
    });
    const memo = new ContentRulesMemo();
    const bodies = async (id: string) =>
      (await filterEventsForViewer(as('viewer'), all, { filters: own(id), memo })).flatMap(
        (e) => (e.data.comment as { body: string } | undefined)?.body || [],
      );
    const [theirs, others] = await Promise.all([bodies('usr_editor'), bodies('usr_viewer')]);
    expect(new Set(theirs)).toEqual(new Set(['what live says', 'what removed says']));
    expect(others).toEqual([]);
  });
});
