import { expect, test } from '@playwright/test';
import { database, makeAdministrator, throwawayOrg } from '../helpers';

// "Will we see what somebody did after signing up, to know why they gave
// up?" Before this only the features that reached the API were recorded;
// which screens somebody looked at, for how long and which one they left
// from could only be read by hand from the load balancer's log.

const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1';

test.describe.configure({ timeout: 180_000 });

test('a new account is told screen by screen, up to the screen it left from', async () => {
  const prisma = database();
  // Opened a moment ago: the helper's accounts are two days old by default.
  const org = await throwawayOrg(prisma, {
    tier: 'PRO',
    totalChannels: 5,
    channels: 0,
    createdAt: new Date(),
  });
  const staff = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 3, channels: 0 });
  try {
    const send = async (events: unknown[]) => {
      const res = await org.api.post('/telemetry/events', {
        headers: { 'user-agent': SAFARI },
        data: { events },
      });
      expect(res.status(), await res.text()).toBe(204);
    };
    // What the browser reports as the person moves around and then leaves.
    await send([{ feature: 'page.view', outcome: 'ok', code: '_billing' }]);
    await send([{ feature: 'page.view', outcome: 'ok', code: '_launches' }]);
    await send([{ feature: 'channels.add.open', outcome: 'ok' }]);
    await send([
      { feature: 'page.left', outcome: 'ok', code: '_launches', durationMs: 40_000 },
    ]);
    await expect
      .poll(() =>
        prisma.featureEvent.count({
          where: { organizationId: org.orgId, feature: { in: ['page.view', 'page.left'] } },
        })
      )
      .toBe(3);

    // A screen that waited to be sent says how long ago it came up, and is
    // recorded at that time, not at the time of the request.
    await send([{ feature: 'page.view', outcome: 'ok', code: '_plugs', agoMs: 600_000 }]);
    await expect
      .poll(async () => {
        const waited = await prisma.featureEvent.findFirst({
          where: { organizationId: org.orgId, feature: 'page.view', code: '_plugs' },
        });
        return waited ? Math.round((Date.now() - waited.createdAt.getTime()) / 60_000) : null;
      })
      .toBe(10);
    await prisma.featureEvent.deleteMany({ where: { organizationId: org.orgId, code: '_plugs' } });
    const tooOld = await org.api.post('/telemetry/events', {
      data: { events: [{ feature: 'page.view', outcome: 'ok', code: '_plugs', agoMs: 4_000_000 }] },
    });
    expect(tooOld.status()).toBe(400);

    // A name the browser made up is refused, and so is anything but a code.
    const invented = await org.api.post('/telemetry/events', {
      data: { events: [{ feature: 'page.click', outcome: 'ok' }] },
    });
    expect(invented.status()).toBe(400);
    const text = await org.api.post('/telemetry/events', {
      data: { events: [{ feature: 'page.view', outcome: 'ok', code: '/launches?q=my post' }] },
    });
    expect(text.status()).toBe(400);

    // Only staff reads it.
    expect((await org.api.get('/admin/first-sessions')).status()).toBe(403);
    await makeAdministrator(prisma, { api: staff.api, userId: staff.userId });
    await expect
      .poll(async () => (await staff.api.get('/admin/first-sessions')).status(), {
        timeout: 60_000,
      })
      .toBe(200);
    expect((await staff.api.get('/admin/first-sessions?days=365')).status()).toBe(400);

    const { days, accounts } = await (await staff.api.get('/admin/first-sessions?days=1')).json();
    expect(days).toBe(1);
    const account = accounts.find((a: any) => a.organizationId === org.orgId);
    expect(account, 'the new account is listed').toBeTruthy();
    expect(account.visits).toBe(1);
    const [session] = account.sessions;
    expect(session.browser).toBe('ios:safari');
    expect(session.lastScreen).toBe('/launches');
    expect(session.left).toBe(true);
    expect(session.line).toMatch(
      /^\/billing \d+ s → \/launches 40 s → channels\.add\.open → left$/
    );
  } finally {
    await prisma.featureEvent.deleteMany({
      where: { organizationId: { in: [org.orgId, staff.orgId] } },
    });
    await org.remove();
    await staff.remove();
    await prisma.$disconnect();
  }
});
