import { APIRequestContext, expect, test } from '@playwright/test';
import {
  database,
  draftBody,
  listPosts,
  makeAdministrator,
  signedIn,
  throwawayOrg,
} from '../helpers';
import { USERS } from '../seed';

// Every use of a feature by a customer is recorded with whether it worked:
// the route interceptor for the API, the posts repository for publishing (in
// the worker), POST /telemetry/events for the browser. Here on the whole
// stack: real migrations, a real Temporal worker, the fake platform.

const FAKE = 'http://localhost:58080';
const prisma = database();
let api: APIRequestContext;
let orgA: string;

test.beforeAll(async () => {
  api = await signedIn('a');
  orgA = (
    await prisma.organization.findFirstOrThrow({ where: { name: USERS.a.org } })
  ).id;
});
test.afterAll(async () => {
  await api.dispose();
  await prisma.$disconnect();
});

test.describe.configure({ mode: 'serial', timeout: 120_000 });

const eventsSince = (since: Date, feature: string) =>
  prisma.featureEvent.findMany({
    where: { feature, organizationId: orgA, createdAt: { gte: since } },
    orderBy: { createdAt: 'desc' },
  });

const waitForEvent = async (since: Date, feature: string, outcome: string) => {
  await expect
    .poll(
      async () =>
        (await eventsSince(since, feature)).some((e) => e.outcome === outcome),
      { timeout: 90_000, intervals: [500, 1_000, 2_000] }
    )
    .toBe(true);
  return (await eventsSince(since, feature)).find((e) => e.outcome === outcome)!;
};

test('a saved draft is recorded as a use that worked', async () => {
  const since = new Date();
  const res = await api.post('/posts', {
    data: draftBody('a', `[stack] feature event draft ${Date.now()}`),
  });
  expect(res.status(), await res.text()).toBe(201);

  const event = await waitForEvent(since, 'composer.post.draft', 'ok');
  expect(event).toMatchObject({
    client: 'web',
    source: 'server',
    code: null,
    userId: expect.any(String),
  });
  expect(event.durationMs).toBeGreaterThanOrEqual(0);
});

test('the phone app is told apart by its header', async () => {
  const since = new Date();
  const res = await api.post('/posts', {
    headers: { 'x-client': 'mobile' },
    data: draftBody('a', `[stack] feature event phone ${Date.now()}`),
  });
  expect(res.status(), await res.text()).toBe(201);
  expect((await waitForEvent(since, 'composer.post.draft', 'ok')).client).toBe(
    'mobile'
  );
});

test('a refused request is recorded as rejected with its status', async () => {
  const since = new Date();
  const res = await api.post('/posts/tags', { data: { name: 42 } });
  expect(res.status()).toBe(400);
  const event = await waitForEvent(since, 'composer.tag.create', 'rejected');
  expect(event.code).toMatch(/^HTTP_400/);
});

// A plan limit refuses in PoliciesGuard, before any interceptor runs: it
// was a customer's use all the same, and the kind Admin -> Features exists
// to show (a limit people keep hitting).
test('a use a plan limit refused in a guard is recorded as rejected', async () => {
  const since = new Date();
  const starter = await signedIn('b');
  try {
    expect((await starter.get('/integrations/social/youtube')).status()).toBe(402);
    await expect
      .poll(
        async () =>
          prisma.featureEvent.findFirst({
            where: {
              feature: { startsWith: 'channels.connect.start' },
              outcome: 'rejected',
              createdAt: { gte: since },
              organizationId: { not: orgA },
            },
          }),
        { timeout: 30_000 }
      )
      .toMatchObject({ code: expect.stringMatching(/^HTTP_402/), client: 'web' });
  } finally {
    await starter.dispose();
  }
});

test('a post that went out is recorded with its platform', async () => {
  const since = new Date();
  const content = `[stack] feature event publish ${Date.now()}`;
  const res = await api.post('/posts', {
    data: {
      type: 'now',
      shortLink: false,
      date: new Date().toISOString(),
      tags: [],
      posts: [
        {
          integration: { id: USERS.a.mastodon.id },
          value: [{ content, image: [] }],
          settings: { __type: 'mastodon' },
        },
      ],
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  expect((await waitForEvent(since, 'composer.post.now', 'ok')).client).toBe(
    'web'
  );

  const published = await waitForEvent(since, 'publish.post', 'ok');
  expect(published).toMatchObject({ client: 'system', provider: 'mastodon' });
  expect(published.durationMs).toBeGreaterThanOrEqual(0);

  // The activity and then the workflow both record the release: one event
  // per post that went out. Other specs publish on this channel at the same
  // time, so the count is compared with the posts, not with one.
  await expect
    .poll(
      async () => {
        const [events, posts] = await Promise.all([
          prisma.featureEvent.count({
            where: {
              feature: 'publish.post',
              outcome: 'ok',
              organizationId: orgA,
              createdAt: { gte: since },
            },
          }),
          prisma.post.count({
            where: {
              organizationId: orgA,
              parentPostId: null,
              state: 'PUBLISHED',
              publishedAt: { gte: since },
            },
          }),
        ]);
        return events - posts;
      },
      { timeout: 60_000, intervals: [1_000, 2_000] }
    )
    .toBe(0);
});

test('a post the platform refused is recorded as failed, with a code and no platform text', async () => {
  const since = new Date();
  const content = `[stack] feature event refused ${Date.now()}`;
  expect(
    (await api.post(`${FAKE}/__fail`, { data: { match: content } })).ok()
  ).toBe(true);
  const res = await api.post('/posts', {
    data: {
      type: 'now',
      shortLink: false,
      date: new Date().toISOString(),
      tags: [],
      posts: [
        {
          integration: { id: USERS.a.mastodon.id },
          value: [{ content, image: [] }],
          settings: { __type: 'mastodon' },
        },
      ],
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  expect((await listPosts(api)).some((p) => p.content.includes(content))).toBe(
    true
  );

  const failed = await waitForEvent(since, 'publish.post', 'failed');
  expect(failed.provider).toBe('mastodon');
  expect(failed.code).toMatch(/^[A-Z_]+$/);
  expect(JSON.stringify(failed)).not.toContain('character limit');
});

test('the browser reports its own steps, only by names the catalog lists', async () => {
  const since = new Date();
  const ok = await api.post('/telemetry/events', {
    data: {
      events: [
        { feature: 'studio.export.image', outcome: 'ok', durationMs: 1200 },
        { feature: 'page.crash', outcome: 'failed', code: 'TypeError:studio' },
      ],
    },
  });
  expect(ok.status(), await ok.text()).toBe(204);
  const exported = await waitForEvent(since, 'studio.export.image', 'ok');
  expect(exported).toMatchObject({ source: 'browser', durationMs: 1200 });
  expect((await waitForEvent(since, 'page.crash', 'failed')).code).toBe(
    'TypeError:studio'
  );

  const invented = await api.post('/telemetry/events', {
    data: { events: [{ feature: 'made.up', outcome: 'ok' }] },
  });
  expect(invented.status()).toBe(400);
});

test('the admin panel reads the uses back per feature, failures first', async () => {
  const staff = await throwawayOrg(prisma, {
    tier: 'STANDARD',
    totalChannels: 3,
    channels: 0,
  });
  try {
    await makeAdministrator(prisma, { api: staff.api, userId: staff.userId });
    await expect
      .poll(async () => (await staff.api.get('/admin/feature-health')).status(), {
        timeout: 60_000,
      })
      .toBe(200);

    const health = await (
      await staff.api.get('/admin/feature-health?hours=1')
    ).json();
    expect(health.hours).toBe(1);
    const publish = health.features.find(
      (f: { feature: string }) => f.feature === 'publish.post'
    );
    expect(publish).toMatchObject({
      ok: expect.any(Number),
      failed: expect.any(Number),
      organizations: expect.any(Number),
    });
    expect(publish.failed).toBeGreaterThanOrEqual(1);
    expect(publish.lastFailedCode).toMatch(/^[A-Z_]+$/);

    const failures = await (
      await staff.api.get(
        '/admin/feature-events?hours=1&feature=composer.tag.create&outcome=rejected'
      )
    ).json();
    expect(failures.items[0]).toMatchObject({
      feature: 'composer.tag.create',
      outcome: 'rejected',
      organizationId: orgA,
      organizationName: expect.any(String),
    });

    expect(
      (await staff.api.get('/admin/feature-health?hours=99999')).status()
    ).toBe(400);
    // A customer cannot read it.
    expect((await api.get('/admin/feature-health')).status()).toBe(403);
  } finally {
    await staff.remove();
  }
});
