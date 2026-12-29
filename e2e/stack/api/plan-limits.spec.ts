import { expect, request, test } from '@playwright/test';
import { BACKEND_URL, database, signedIn, throwawayOrg, makeAdministrator } from '../helpers';

// What a plan pays for (pricing.ts allowedProviders). Organisation A is on
// Pro, B on Starter; billing is on in the stack like in production.

const connect = (platform: string) => `/integrations/social/${platform}`;

test('Starter cannot connect Pro or Business platforms', async () => {
  const starter = await signedIn('b');
  for (const platform of ['youtube', 'gmb', 'devto', 'x', 'discord']) {
    expect((await starter.get(connect(platform))).status(), platform).toBe(402);
  }
  // The message names the platform as the picker does, not by its identifier
  // ("The youtube channel…").
  expect(await (await starter.get(connect('youtube'))).text()).toContain("The YouTube channel isn't included in your plan");
  expect(await (await starter.get(connect('x'))).text()).toContain('The X channel');
  await starter.dispose();
});

test('Starter can start connecting its own platforms', async () => {
  const starter = await signedIn('b');
  for (const platform of ['facebook', 'instagram', 'tiktok', 'linkedin', 'linkedin-page', 'threads', 'bluesky', 'mastodon', 'telegram']) {
    expect((await starter.get(connect(platform))).status(), platform).not.toBe(402);
  }
  await starter.dispose();
});

test('Pro gets YouTube, Threads, Bluesky, Mastodon and Telegram but not X or Discord', async () => {
  const pro = await signedIn('a');
  for (const platform of ['youtube', 'threads', 'bluesky', 'mastodon', 'telegram']) {
    expect((await pro.get(connect(platform))).status(), platform).not.toBe(402);
  }
  for (const platform of ['x', 'discord']) {
    expect((await pro.get(connect(platform))).status(), platform).toBe(402);
  }
  await pro.dispose();
});

test('an unknown platform is 400, and reconnecting a channel you lack is 404', async () => {
  const pro = await signedIn('a');
  expect((await pro.get(connect('not-a-platform'))).status()).toBe(400);
  expect((await pro.get(`${connect('youtube')}?refresh=not-my-channel`)).status()).toBe(404);
  await pro.dispose();
});

// How many channels a plan holds (subscription.totalChannels: 3/6/12), and
// the trial cap of 3 whatever the tier (pricing.ts TRIAL_CHANNEL_CAP). Each
// case gets its own organisation: filling A or B would break other specs.

test.describe('channel count', () => {
  const prisma = database();
  const orgs: { remove: () => Promise<void> }[] = [];
  const org = async (options: Parameters<typeof throwawayOrg>[1]) => {
    const created = await throwawayOrg(prisma, options);
    orgs.push(created);
    return created;
  };
  test.afterAll(async () => {
    for (const created of orgs) await created.remove();
    await prisma.$disconnect();
  });

  // One slot rule for every entry point (pricing.ts channelsInUse): a channel
  // waiting to be reconnected keeps its slot, a disabled one frees it.
  test('a channel waiting for reconnection keeps its slot; a disabled one frees it', async () => {
    const waiting = await org({ tier: 'STANDARD', totalChannels: 3, channels: 3, provider: 'linkedin' });
    await prisma.integration.update({ where: { id: waiting.channelIds[0] }, data: { refreshNeeded: true } });
    expect((await waiting.api.get(connect('facebook'))).status(), 'refreshNeeded still counts').toBe(402);

    const freed = await org({ tier: 'STANDARD', totalChannels: 3, channels: 3, provider: 'linkedin' });
    await prisma.integration.update({ where: { id: freed.channelIds[0] }, data: { disabled: true } });
    expect((await freed.api.get(connect('facebook'))).status(), 'disabled frees a slot').not.toBe(402);
    // And re-enabling it, with the slot now free, is allowed.
    expect((await freed.api.post('/integrations/enable', { data: { id: freed.channelIds[0] } })).status()).toBeLessThan(300);
  });

  // Two channels switched on at once both saw the one free slot.
  test('one free slot, two channels switched on at once: only one is', async () => {
    const full = await org({ tier: 'STANDARD', totalChannels: 3, channels: 4, provider: 'linkedin' });
    await prisma.integration.updateMany({
      where: { id: { in: full.channelIds.slice(2) } },
      data: { disabled: true },
    });
    const statuses = await Promise.all(
      full.channelIds.slice(2).map(async (id) =>
        (await full.api.post('/integrations/enable', { data: { id } })).status()
      )
    );
    expect(statuses.filter((s) => s < 300)).toHaveLength(1);
    expect(
      await prisma.integration.count({ where: { organizationId: full.orgId, disabled: false, deletedAt: null } })
    ).toBe(3);
  });

  test('Starter with 3 of 3 channels cannot start connecting a 4th', async () => {
    const { api } = await org({ tier: 'STANDARD', totalChannels: 3, channels: 3, provider: 'linkedin' });
    const res = await api.get(connect('linkedin'));
    expect(res.status()).toBe(402);
    expect((await res.json()).message).toContain('maximum number of channels');
  });

  test('Starter with 2 of 3 channels can', async () => {
    const { api } = await org({ tier: 'STANDARD', totalChannels: 3, channels: 2, provider: 'linkedin' });
    expect((await api.get(connect('linkedin'))).status()).toBe(200);
  });

  // The refusal says it is the trial's limit and what the plan has.
  test('a Pro trial is capped at 2 channels, the same Pro paid is not', async () => {
    const trial = await org({ tier: 'PRO', totalChannels: 6, channels: 2, isTrailing: true });
    const refused = await trial.api.get(connect('mastodon'));
    expect(refused.status()).toBe(402);
    const body = await refused.json();
    expect(body.message).toBe('Your free trial includes 2 channels. Your Pro plan includes 20 channels. End the trial to start your plan now.');
    expect(body.trial).toBe(true);
    expect((await trial.api.get(connect('youtube'))).status()).toBe(402);

    const paid = await org({ tier: 'PRO', totalChannels: 6, channels: 2 });
    expect((await paid.api.get(connect('mastodon'))).status()).toBe(200);
  });

  test('a Business trial with 1 channel can still add a 2nd', async () => {
    const { api } = await org({ tier: 'ULTIMATE', totalChannels: 12, channels: 1, isTrailing: true });
    expect((await api.get(connect('mastodon'))).status()).toBe(200);
  });

  test('a full org can still reconnect a channel it has', async () => {
    // Reconnecting adds nothing, so the cap must not lock a full org out of
    // repairing a token. `refresh` carries the channel's internalId — what
    // launches.component.tsx and render.analytics.tsx send.
    const { api, channelIds } = await org({ tier: 'STANDARD', totalChannels: 3, channels: 3, provider: 'linkedin' });
    const res = await api.get(`${connect('linkedin')}?refresh=${channelIds[0]}-internal`);
    expect(res.status(), await res.text()).not.toBe(402);
    expect(res.status()).toBeLessThan(500);
  });
});

// LinkedIn Pages are a channel like the others: from Starter, as many as the
// plan's channel slots, any number of posts a day, repeating posts included.
test('LinkedIn Pages: from Starter, more than five per workspace, through the dashboard and the public API', async () => {
  const prisma = database();
  const starter = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 8, channels: 0 });
  const org = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 15, channels: 0 });
  const { apiKey } = await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } });
  const publicApi = await request.newContext({
    baseURL: `${BACKEND_URL}/public/v1/`,
    extraHTTPHeaders: { authorization: apiKey! },
  });
  try {
    const onStarter = await starter.api.get(connect('linkedin-page'));
    expect(onStarter.status(), await onStarter.text()).toBe(200);

    const listed = (await (await org.api.get('/integrations')).json()).social.find(
      (p: any) => p.identifier === 'linkedin-page'
    );
    expect(listed).toMatchObject({ enabled: true });
    expect(listed.preview).toBeFalsy();

    for (let i = 0; i < 5; i++) {
      await prisma.integration.create({
        data: {
          id: `stack-li-page-${org.orgId}-${i}`,
          internalId: `li-page-${org.orgId}-${i}`,
          organizationId: org.orgId,
          name: `Page ${i}`,
          providerIdentifier: 'linkedin-page',
          type: 'social',
          token: 'fake-token',
          profile: 'page',
        },
      });
    }
    const sixth = await org.api.get(connect('linkedin-page'));
    expect(sixth.status(), await sixth.text()).toBe(200);
    expect((await publicApi.get('social/linkedin-page')).status()).toBe(200);

    const reconnect = await org.api.get(`${connect('linkedin-page')}?refresh=li-page-${org.orgId}-0`);
    expect(reconnect.status(), await reconnect.text()).toBe(200);
  } finally {
    await publicApi.dispose();
    await prisma.integration.deleteMany({ where: { organizationId: org.orgId } });
    await org.remove();
    await starter.remove();
    await prisma.$disconnect();
  }
});

test('LinkedIn Pages: several posts a day on one Page, moved onto a busy day, and repeating', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 8, channels: 0 });
  const day = new Date(Date.now() + 3 * 86_400_000);
  day.setUTCHours(9, 0, 0, 0);
  const at = (hours: number) => new Date(day.getTime() + hours * 3_600_000).toISOString().slice(0, 19);
  const page = `stack-li-post-${org.orgId}`;
  const schedule = (date: string, posts: unknown[], extra: Record<string, unknown> = {}) =>
    org.api.post('/posts', { data: { type: 'schedule', shortLink: false, date, tags: [], posts, ...extra } });
  const one = (content: string) => ({
    integration: { id: page },
    value: [{ content, image: [] }],
    settings: { __type: 'linkedin-page' },
  });
  try {
    await prisma.integration.create({
      data: {
        id: page,
        internalId: `li-post-${org.orgId}`,
        organizationId: org.orgId,
        name: 'Page',
        providerIdentifier: 'linkedin-page',
        type: 'social',
        token: 'fake-token',
        profile: 'page',
      },
    });
    const first = await schedule(at(0), [one('morning')]);
    expect(first.status(), await first.text()).toBe(201);
    const second = await schedule(at(5), [one('afternoon')]);
    expect(second.status(), await second.text()).toBe(201);

    // A post from another day moves onto the busy day.
    const later = await schedule(at(48), [one('later')]);
    expect(later.status(), await later.text()).toBe(201);
    const [{ postId }] = (await later.json()) as { postId: string }[];
    const moved = await org.api.put(`/posts/${postId}/date`, { data: { date: at(7), action: 'update' } });
    expect(moved.status(), await moved.text()).toBe(200);

    // Two posts for the Page in one request.
    const twice = await schedule(at(96), [one('twice 0'), one('twice 1')]);
    expect(twice.status(), await twice.text()).toBe(201);

    // A repeating post.
    const repeating = await schedule(at(120), [one('daily')], { inter: 1 });
    expect(repeating.status(), await repeating.text()).toBe(201);
  } finally {
    await prisma.post.deleteMany({ where: { organizationId: org.orgId } });
    await prisma.integration.deleteMany({ where: { organizationId: org.orgId } });
    await org.remove();
    await prisma.$disconnect();
  }
});

// Google Business Profile left the preview on 2026-11-17 (Google approved
// the API): an offered platform from Pro, behind the plan like the others.
// Nothing is in the preview list now, so no one gets past a plan with it.
test('Google Business Profile is offered from Pro, and the other platforms keep their plans', async () => {
  const prisma = database();
  const customer = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 5, channels: 0 });
  const pro = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 8, channels: 0 });
  const admin = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 5, channels: 0 });
  // Before admin's first request: the auth middleware caches the user.
  const adminUser = (await prisma.userOrganization.findFirstOrThrow({ where: { organizationId: admin.orgId } })).userId;
  await makeAdministrator(prisma, { api: admin.api, userId: adminUser });
  try {
    // Offered, named as Google names it, and not a preview any more.
    const listed = (await (await pro.api.get('/integrations')).json()).social.find(
      (p: any) => p.identifier === 'gmb'
    );
    expect(listed).toMatchObject({ enabled: true, name: 'Google Business Profile' });
    expect(listed.preview).toBeFalsy();
    expect(listed.adminOnly).toBeFalsy();
    expect((await pro.api.get(connect('gmb'))).status()).toBe(200);
    // Starter: the plan's 402, for a super admin too (no preview pass left).
    for (const who of [customer, admin]) {
      const res = await who.api.get(connect('gmb'));
      expect(res.status(), await res.text()).toBe(402);
    }

    // Dev.to is offered from Pro as well: listed as enabled and not a
    // preview, connectable on Pro (the customer's own API key), and the
    // plan's 402 on Starter, for a super admin too.
    const devto = (await (await pro.api.get('/integrations')).json()).social.find(
      (p: any) => p.identifier === 'devto'
    );
    expect(devto).toMatchObject({ enabled: true, name: 'Dev.to' });
    expect(devto.preview).toBeFalsy();
    expect(devto.adminOnly).toBeFalsy();
    expect(devto.customFields).toMatchObject([{ key: 'apiKey', type: 'password' }]);
    const devtoOnPro = await pro.api.get(connect('devto'));
    expect(devtoOnPro.status(), await devtoOnPro.text()).toBe(200);
    for (const who of [customer, admin]) {
      const res = await who.api.get(connect('devto'));
      expect(res.status(), await res.text()).toBe(402);
    }

    // WordPress left the preview on 2026-11-01: Business only, so Starter
    // gets the plan's 402, not "Coming soon".
    const wordpress = await customer.api.get(connect('wordpress'));
    expect(wordpress.status(), await wordpress.text()).toBe(402);

    // Pinterest left the preview on 2026-10-27 (Standard access approved):
    // a customer on Starter connects it like the other Starter platforms.
    const pinterest = (await (await customer.api.get('/integrations')).json()).social.find(
      (p: any) => p.identifier === 'pinterest'
    );
    expect(pinterest).toMatchObject({ enabled: true });
    expect(pinterest.adminOnly).toBeFalsy();
    expect((await customer.api.get(connect('pinterest'))).status()).toBe(200);

    // Instagram without a Facebook Page passed Meta's App Review (2026-10-26):
    // a customer on Starter sees it and connects it like Instagram.
    const catalogue = await (await customer.api.get('/integrations')).json();
    const standalone = catalogue.social.find(
      (p: any) => p.identifier === 'instagram-standalone'
    );
    expect(standalone).toMatchObject({
      enabled: true,
      name: 'Instagram\n(no Facebook Page)',
    });
    expect(standalone.adminOnly).toBeFalsy();
    expect(
      catalogue.social.find((p: any) => p.identifier === 'instagram')
    ).toMatchObject({ enabled: true, name: 'Instagram\n(with Facebook Page)' });
    expect((await customer.api.get(connect('instagram-standalone'))).status()).toBe(200);

    // X is offered on Business only: Pro is sent to upgrade, and a super
    // admin on Starter follows the plan like anyone.
    const proAnswer = await pro.api.get(connect('x'));
    expect(proAnswer.status(), await proAnswer.text()).toBe(402);
    expect(await proAnswer.text()).toContain("isn't included in your plan");
    expect((await admin.api.get(connect('x'))).status()).toBe(402);
  } finally {
    await customer.remove();
    await pro.remove();
    await admin.remove();
    await prisma.$disconnect();
  }
});

// Instagram App Review: Meta's reviewer signs in as review@, which must not be
// a super admin. Its organisation, named in PREVIEW_ORGANIZATIONS, gets the
// preview platforms the way a super admin does; others do not. The list is
// empty today, so the reviewer's organisation follows its plan like anyone.
test('a preview organisation is marked, and with no preview platform it follows its plan', async () => {
  const prisma = database();
  const reviewer = await throwawayOrg(prisma, {
    tier: 'STANDARD',
    totalChannels: 5,
    channels: 0,
    id: 'stack-preview-org',
  });
  const customer = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 5, channels: 0 });
  try {
    const self = await (await reviewer.api.get('/user/self')).json();
    expect(self).toMatchObject({ previewChannels: true, isSuperAdmin: false });
    expect((await (await customer.api.get('/user/self')).json()).previewChannels).toBe(false);

    expect((await reviewer.api.get(connect('pinterest'))).status()).toBe(200);
    for (const who of [reviewer, customer]) {
      expect((await who.api.get(connect('gmb'))).status()).toBe(402);
      expect((await who.api.get(connect('devto'))).status()).toBe(402);
      expect((await who.api.get(connect('x'))).status()).toBe(402);
    }
  } finally {
    await reviewer.remove();
    await customer.remove();
    await prisma.$disconnect();
  }
});

// Several pages of one login are saved in one request ({ pages: [...] }).
// The pages are read from the platform with the login's token, which the
// stack has not got: every page fails, is reported, and nothing is saved.
test('several pages of one login: one request, failures reported, nothing half-saved', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 8, channels: 0 });
  const login = `stack-li-login-${org.orgId}`;
  try {
    await prisma.integration.create({
      data: {
        id: login,
        internalId: `person-${org.orgId}`,
        rootInternalId: `person-${org.orgId}`,
        organizationId: org.orgId,
        name: 'Person',
        providerIdentifier: 'linkedin-page',
        type: 'social',
        token: 'fake-token',
        profile: 'person',
        inBetweenSteps: true,
      },
    });
    const save = (data: unknown) =>
      org.api.post(`/integrations/provider/${login}/connect`, { data });

    const res = await save({ pages: [{ page: 'org-1' }, { page: 'org-2' }] });
    expect(res.status(), await res.text()).toBe(201);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.failed.map((f: { index: number }) => f.index).sort()).toEqual([0, 1]);
    // No copy of the login is left behind, and the login still waits for a page.
    const rows = await prisma.integration.findMany({
      where: { organizationId: org.orgId, deletedAt: null },
    });
    expect(rows.map((r) => r.id)).toEqual([login]);
    expect(rows[0].inBetweenSteps).toBe(true);

    expect((await save({ pages: [] })).status()).toBe(400);
    expect(
      (await save({ pages: Array.from({ length: 101 }, (_, i) => ({ page: `o${i}` })) })).status()
    ).toBe(400);
  } finally {
    await prisma.integration.deleteMany({ where: { organizationId: org.orgId } });
    await org.remove();
    await prisma.$disconnect();
  }
});
