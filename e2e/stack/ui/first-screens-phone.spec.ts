import { expect, Page, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// What a new customer sees on a phone between signing up and the first post:
// the plan screen, the first window, the trial bar and the composer, at the
// widths phones really have. The phone-width spec measured one width (390)
// on accounts that already had a plan, so none of this was looked at.
test.use({ storageState: { cookies: [], origins: [] }, isMobile: true, hasTouch: true });

const PHONES = [
  { width: 320, height: 568 },
  { width: 360, height: 740 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
];

const noSidewaysScroll = async (page: Page, width: number) => {
  expect(await page.evaluate(() => window.innerWidth)).toBe(width);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth)
  ).toBe(width);
};

const withoutPlan = async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  await prisma.subscription.deleteMany({ where: { organizationId: org.orgId } });
  await prisma.organization.update({ where: { id: org.orgId }, data: { allowTrial: true } });
  return { prisma, org };
};

const planScreen = async (page: Page, path = '/billing') => {
  await page.context().route(/js\.stripe\.com/, (route) => route.abort());
  await page.route('**/api/user/self', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), allowTrial: true } });
  });
  await page.goto(path);
  await expect(
    page.getByTestId('trial-limits').filter({ visible: true }).first()
  ).toContainText('Your 5-day free trial includes:', { timeout: 20_000 });
};

for (const phone of PHONES) {
  test.describe(() => {
    test.use({ viewport: phone });
    test(`${phone.width} px: the plan screen of a new account @safari`, async ({ page, context }) => {
      const { prisma, org } = await withoutPlan();
      try {
        await context.addCookies((await org.api.storageState()).cookies);
        await planScreen(page);
        await noSidewaysScroll(page, phone.width);

        // The plans are above the box on a phone, and the text says so.
        await expect(page.getByTestId('trial-pick-plan-above')).toBeVisible();
        await expect(page.getByText('Pick a plan on the right')).toBeHidden();

        // A bullet of the trial list never sits on the item before it: items
        // on one line are further apart than the bullet's indent.
        const items = await page
          .getByTestId('trial-limits')
          .filter({ visible: true })
          .first()
          .locator('li')
          .evaluateAll((list) =>
            list.map((li) => {
              const r = li.getBoundingClientRect();
              return { top: Math.round(r.top), left: r.left, right: r.right };
            })
          );
        expect(items).toHaveLength(6);
        for (let i = 1; i < items.length; i++) {
          if (items[i].top === items[i - 1].top) {
            expect(items[i].left - items[i - 1].right).toBeGreaterThanOrEqual(30);
          }
        }

        // Three plans, one under another, each as wide as the screen allows.
        const plans = await page
          .getByRole('button', { name: /£\d+/ })
          .filter({ visible: true })
          .evaluateAll((list) =>
            list.map((b) => {
              const r = b.getBoundingClientRect();
              return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width) };
            })
          );
        expect(plans).toHaveLength(3);
        expect(new Set(plans.map((p) => p.x)).size).toBe(1);
        expect(plans[1].y).toBeGreaterThan(plans[0].y);
        expect(plans[2].y).toBeGreaterThan(plans[1].y);
        expect(plans[0].width).toBeGreaterThan(phone.width - 64);

        // Every icon of the header takes a touch 44px wide and high. The
        // icons do not all arrive with the plans (one waits for its own
        // request), so they are counted once they are there.
        const headerButtons = page.locator('button[aria-label]').filter({ visible: true });
        await expect
          .poll(() =>
            headerButtons.evaluateAll(
              (list) => list.filter((b) => b.getBoundingClientRect().top < 92).length
            )
          )
          .toBeGreaterThanOrEqual(3);
        const targets = await headerButtons
          .evaluateAll((list) =>
            list
              .filter((b) => b.getBoundingClientRect().top < 92)
              .map((b) => {
                const r = b.getBoundingClientRect();
                const after = getComputedStyle(b, '::after');
                const grow = after.content === 'none' ? 0 : -2 * parseFloat(after.left || '0');
                return {
                  name: b.getAttribute('aria-label'),
                  width: Math.round(r.width + grow),
                  height: Math.round(r.height + grow),
                };
              })
          );
        expect(targets.length).toBeGreaterThanOrEqual(3);
        for (const target of targets) {
          expect(target.width, String(target.name)).toBeGreaterThanOrEqual(44);
          expect(target.height, String(target.name)).toBeGreaterThanOrEqual(44);
        }

        // The close button of a window is a 44px target too.
        await page.getByRole('button', { name: 'Change Language' }).click();
        // Polled: the window grows into place, and the button with it.
        const closeButton = page.getByRole('button', { name: 'Close' });
        await expect
          .poll(async () => Math.round((await closeButton.boundingBox())!.width))
          .toBeGreaterThanOrEqual(44);
        const close = (await closeButton.boundingBox())!;
        expect(Math.round(close.height)).toBeGreaterThanOrEqual(44);
        expect(close.x + close.width).toBeLessThanOrEqual(phone.width);
      } finally {
        await org.remove();
        await prisma.$disconnect();
      }
    });
  });
}

// "Start Pro trial" on the landing page opened the plan screen on Starter,
// and a reload of the plan screen put a chosen plan back to Starter.
test.describe(() => {
  test.use({ viewport: PHONES[2] });
  test('the plan from the landing page link, and the one picked here, survive a reload @safari', async ({ page, context }) => {
    const { prisma, org } = await withoutPlan();
    try {
      await context.addCookies((await org.api.storageState()).cookies);
      let started = '';
      await page.route('**/api/billing/start-trial', (route) => {
        started = route.request().postData() || '';
        return route.fulfill({ status: 201, json: { id: 'trial-x' } });
      });
      await planScreen(page, '/billing?plan=pro');
      const plan = (name: RegExp) => page.getByRole('button', { name }).filter({ visible: true });
      await expect(plan(/^Pro/)).toHaveAttribute('aria-pressed', 'true');

      // The link is read once and leaves the address, so a plan picked
      // afterwards is the one a reload keeps.
      await expect(page).not.toHaveURL(/plan=/);
      await plan(/^Business/).click();
      await page.reload();
      await expect(plan(/^Business/)).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });

      await page.route('**/api/billing/check/**', (route) => route.fulfill({ json: { status: 2 } }));
      await page.getByRole('button', { name: 'Start 5-day free trial' }).click();
      await page.waitForURL(/check=trial-x/, { timeout: 20_000 });
      expect(JSON.parse(started)).toMatchObject({ billing: 'ULTIMATE', period: 'MONTHLY' });
      // Once the plan is confirmed the choice is dropped: another workspace
      // opened later in this browser starts on the default plan.
      await expect
        .poll(() => page.evaluate(() => window.localStorage.getItem('postra-chosen-plan')), { timeout: 20_000 })
        .toBeNull();
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await org.remove();
      await prisma.$disconnect();
    }
  });
});

const TRIAL = {
  trial: true,
  endsAt: Date.now() + 5 * 86_400_000 - 60_000,
  hasCard: false,
  channels: { used: 0, limit: 2 },
  posts: { used: 0, limit: 15 },
  images: { used: 0, limit: 10 },
  videos: { used: 0, limit: 1 },
  questions: { used: 0, limit: 50 },
};

const onTrial = async (page: Page) => {
  await page.route('**/api/user/self', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), isTrailing: true } });
  });
  await page.route('**/api/billing/trial', (route) => route.fulfill({ json: TRIAL }));
};

for (const phone of PHONES) {
  test.describe(() => {
    test.use({ viewport: phone });
    test(`${phone.width} px: the trial bar is one line and the first window fits @safari`, async ({ page, context }) => {
      const prisma = database();
      const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 4, channels: 0, isTrailing: true });
      try {
        await context.addCookies((await org.api.storageState()).cookies);
        await onTrial(page);

        // The first window after the trial starts.
        await page.goto('/launches?onboarding=true');
        const go = page.getByRole('button', { name: 'Continue without channels' });
        await expect(go).toBeVisible({ timeout: 20_000 });
        await go.scrollIntoViewIfNeeded();
        const box = (await go.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(phone.width);
        // In the middle: as far from the left edge as from the right.
        expect(Math.abs(box.x - (phone.width - box.x - box.width))).toBeLessThanOrEqual(2);
        await noSidewaysScroll(page, phone.width);
        await go.click();

        for (const screen of ['/launches', '/agents', '/media', '/settings']) {
          await page.goto(screen);
          if (screen === '/agents') {
            // The agent page moves on to its newest thread; the next goto must
            // not start while that is still under way.
            await page.waitForURL(/\/agents\/.+/, { timeout: 20_000 });
          }
          const bar = page.getByTestId('trial-bar');
          await expect(bar).toContainText('Free trial: 5 days left', { timeout: 20_000 });
          // One line: the counters took four and a sixth of the screen.
          expect((await bar.boundingBox())!.height, screen).toBeLessThanOrEqual(52);
          // And whole: the title gives way to the button, but is not cut.
          const title = bar.getByText('Free trial: 5 days left');
          expect(await title.evaluate((el) => el.scrollWidth - el.clientWidth), screen).toBeLessThanOrEqual(0);
          await expect(bar.getByText('Posts 0 / 15')).toBeHidden();
          await noSidewaysScroll(page, phone.width);
        }

        // The counters open from the arrow and still fit the screen.
        const bar = page.getByTestId('trial-bar');
        await bar.getByTestId('trial-bar-toggle').click();
        for (const text of ['Channels 0 / 2', 'Posts 0 / 15', 'AI images 0 / 10', 'AI videos 0 / 1', 'Agent questions 0 / 50']) {
          await expect(bar.getByText(text)).toBeVisible();
        }
        await noSidewaysScroll(page, phone.width);
      } finally {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await org.remove();
        await prisma.$disconnect();
      }
    });
  });
}

// The first post on a phone, on a trial: the composer opens from the
// calendar, takes text, and its buttons are on the screen.
for (const phone of PHONES) {
  test.describe(() => {
    test.use({ viewport: phone });
    test(`${phone.width} px: the composer of a trial account fits and saves a draft @safari`, async ({ page, context }) => {
      const prisma = database();
      const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 1, isTrailing: true });
      try {
        await context.addCookies((await org.api.storageState()).cookies);
        await onTrial(page);
        await page.goto('/launches');
        await page.getByRole('button', { name: 'Create Post', exact: true }).filter({ visible: true }).click();
        await page.getByRole('img', { name: 'bluesky', exact: true }).first().click();
        await page.getByRole('textbox').first().click();
        await page.keyboard.type(`First post on a ${phone.width} px phone`);
        await noSidewaysScroll(page, phone.width);
        for (const name of [/^save as draft$/i, /^add to calendar$/i]) {
          const button = page.getByRole('button', { name }).filter({ visible: true }).first();
          await button.scrollIntoViewIfNeeded();
          const box = (await button.boundingBox())!;
          expect(box.x, String(name)).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, String(name)).toBeLessThanOrEqual(phone.width);
          expect(box.height, String(name)).toBeGreaterThanOrEqual(36);
        }
        await page.getByRole('button', { name: /^save as draft$/i }).filter({ visible: true }).first().click();
        await expect
          .poll(() => prisma.post.count({ where: { organizationId: org.orgId, deletedAt: null } }), { timeout: 20_000 })
          .toBe(1);
      } finally {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await org.remove();
        await prisma.$disconnect();
      }
    });
  });
}
