import { APIRequestContext, expect, test } from '@playwright/test';
import {
  anonymous,
  database,
  makeAdministrator,
  throwawayOrg,
} from '../helpers';

// Where an attempt to connect a channel stopped. People who do not know
// their password give up on the platform's own sign-in page, and nothing of
// ours ran there, so the only trace is a start with no return. Every step
// is a feature event with the account, the platform and the kind of browser;
// Admin -> Features reads them back as one row per attempt.

const INSTAGRAM_IN_APP =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 410.0.0.26.115 (iPhone17,1; iOS 18_7; en_GB)';
const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1';

const start = async (api: APIRequestContext, userAgent: string) => {
  const res = await api.get('/integrations/social/mastodon', {
    headers: { 'user-agent': userAgent },
  });
  expect(res.status(), await res.text()).toBe(200);
  return new URL((await res.json()).url).searchParams.get('state')!;
};

test.describe.configure({ timeout: 180_000 });

test('each attempt to connect a channel is one row with the step it stopped at', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, {
    tier: 'PRO',
    totalChannels: 5,
    channels: 0,
  });
  const staff = await throwawayOrg(prisma, {
    tier: 'STANDARD',
    totalChannels: 3,
    channels: 0,
  });
  // The platform sends the browser back to our page, which has no session of
  // its own on this route.
  const page = await anonymous();
  const since = new Date();
  try {
    // 1. Went to the platform from the browser inside Instagram, never came
    //    back.
    await start(org.api, INSTAGRAM_IN_APP);

    // 2. Pressed Cancel on the platform.
    const declined = await start(org.api, SAFARI);
    const back = await page.get(
      `/integrations/social-connect/mastodon/handoff?state=${declined}&error=access_denied`,
      { headers: { 'user-agent': SAFARI } }
    );
    expect(await back.json()).toEqual({ handoff: false });

    // 3. Opened "Add channel", picked the platform, came back and connected.
    const opened = await org.api.post('/telemetry/events', {
      headers: { 'user-agent': SAFARI },
      data: { events: [{ feature: 'channels.add.open', outcome: 'ok' }] },
    });
    expect(opened.status(), await opened.text()).toBe(204);
    await expect
      .poll(() =>
        prisma.featureEvent.count({
          where: { feature: 'channels.add.open', organizationId: org.orgId },
        })
      )
      .toBe(1);
    const state = await start(org.api, SAFARI);
    expect(
      (
        await page.get(
          `/integrations/social-connect/mastodon/handoff?state=${state}`,
          { headers: { 'user-agent': SAFARI } }
        )
      ).status()
    ).toBe(200);
    const connected = await org.api.post(
      '/integrations/social-connect/mastodon',
      {
        headers: { 'user-agent': SAFARI },
        data: { state, code: `funnel${Date.now()}`, timezone: '0' },
      }
    );
    expect(connected.status(), await connected.text()).toBeLessThan(300);

    // A return nobody started, and one with no state at all.
    await page.get('/integrations/social-connect/mastodon/handoff?state=nobody');
    await page.get('/integrations/social-connect/mastodon/handoff');

    // The connected channel is recorded with its account and the member who
    // finished it (it used to carry neither).
    await expect
      .poll(
        () =>
          prisma.featureEvent.findFirst({
            where: {
              feature: 'channels.connect',
              outcome: 'ok',
              organizationId: org.orgId,
              createdAt: { gte: since },
            },
          }),
        { timeout: 30_000 }
      )
      .toMatchObject({
        provider: 'mastodon',
        userId: org.userId,
        browser: 'ios:safari',
      });
    await expect
      .poll(
        () =>
          prisma.featureEvent.count({
            where: {
              feature: 'channels.connect.return',
              createdAt: { gte: since },
              OR: [{ organizationId: org.orgId }, { organizationId: null }],
            },
          }),
        { timeout: 30_000 }
      )
      .toBeGreaterThanOrEqual(4);
    // The steps of one attempt carry one label, and another attempt another:
    // a hash of the flow's state, never the state.
    const steps = await prisma.featureEvent.findMany({
      where: {
        organizationId: org.orgId,
        createdAt: { gte: since },
        feature: { startsWith: 'channels.connect' },
      },
      select: { feature: true, flow: true, outcome: true },
    });
    const flowsOf = (feature: string, outcome: string) =>
      steps.filter((s) => s.feature === feature && s.outcome === outcome).map((s) => s.flow);
    const [readyFlow] = flowsOf('channels.connect', 'ok');
    expect(readyFlow).toMatch(/^[a-f0-9]{16}$/);
    expect(flowsOf('channels.connect.return', 'ok')).toEqual([readyFlow]);
    expect(flowsOf('channels.connect.start', 'ok')).toContain(readyFlow);
    expect(new Set(flowsOf('channels.connect.start', 'ok')).size).toBe(3);
    expect(flowsOf('channels.connect.return', 'rejected')).not.toContain(readyFlow);
    expect(JSON.stringify(steps)).not.toContain(state);

    // A label is kept, never the User-Agent.
    const kinds = await prisma.featureEvent.findMany({
      where: { organizationId: org.orgId, createdAt: { gte: since } },
      select: { browser: true },
    });
    for (const { browser } of kinds) {
      expect(browser).toMatch(/^[a-z]+:[a-z-]+$/);
    }

    await makeAdministrator(prisma, { api: staff.api, userId: staff.userId });
    await expect
      .poll(
        async () => (await staff.api.get('/admin/connect-funnel')).status(),
        { timeout: 60_000 }
      )
      .toBe(200);
    const funnel = await (
      await staff.api.get('/admin/connect-funnel?hours=24')
    ).json();
    const mine = funnel.attempts.filter(
      (a: { organizationId: string }) => a.organizationId === org.orgId
    );
    expect(mine).toHaveLength(3);
    // Newest first.
    expect(mine[0]).toMatchObject({
      provider: 'mastodon',
      step: 6,
      status: 'ready',
      stop: null,
      browser: 'ios:safari',
      organizationName: expect.stringContaining('Stack throwaway'),
    });
    expect(mine[1]).toMatchObject({
      step: 3,
      status: 'stopped',
      stop: 'declined_at_platform',
      code: 'access_denied',
    });
    // Still inside the half hour a sign-in may take.
    expect(mine[2]).toMatchObject({
      step: 2,
      status: 'in_progress',
      browser: 'ios:in-app-instagram',
    });
    expect(funnel.summary.ready).toBeGreaterThanOrEqual(1);
    expect(funnel.summary.stops.declined_at_platform).toBeGreaterThanOrEqual(1);
    expect(funnel.summary.unmatched).toBeGreaterThanOrEqual(2);

    expect(
      (await staff.api.get('/admin/connect-funnel?hours=99999')).status()
    ).toBe(400);
    // A customer cannot read it.
    expect((await org.api.get('/admin/connect-funnel')).status()).toBe(403);
  } finally {
    await page.dispose();
    await prisma.integration.deleteMany({
      where: { organizationId: org.orgId },
    });
    await staff.remove();
    await org.remove();
    await prisma.$disconnect();
  }
});
