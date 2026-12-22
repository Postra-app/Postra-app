import { expect, Page, test } from '@playwright/test';
import { openComposer } from './ui-helpers';

// What only the browser can say (Admin -> Features): the app's "Page not
// found", an error message shown to the customer, and a request that got no
// answer from the API. The server has no record of any of them, so the page
// reports each to /telemetry/events - checked here in the browser and then
// in what the admin panel reads back.

test.use({ viewport: { width: 1440, height: 900 } });

const reportOf = (page: Page, feature: string) =>
  page.waitForResponse(
    (res) =>
      res.url().endsWith('/telemetry/events') &&
      res.request().method() === 'POST' &&
      (res.request().postData() ?? '').includes(feature),
    { timeout: 30_000 }
  );

const eventsIn = (postData: string | null) =>
  (JSON.parse(postData ?? '{"events":[]}').events ?? []) as {
    feature: string;
    outcome: string;
    code?: string;
  }[];

test('a page that does not exist is reported, with nothing of its address that is not ours', async ({
  page,
}) => {
  const reported = reportOf(page, 'page.not_found');
  await page.goto('/no-such-page/cmh2x9k1z0001abcd');
  // (nothing of this address is ours, so nothing of it is kept)
  await expect(page.getByText('Page not found')).toBeVisible();

  const res = await reported;
  expect(res.status()).toBe(204);
  expect(eventsIn(res.request().postData())).toContainEqual({
    feature: 'page.not_found',
    outcome: 'rejected',
    code: '_:x_:x',
  });
});

test('an answer from in front of the API is reported, and so is the error the customer then sees', async ({
  page,
}) => {
  // What the load balancer sends while no instance answers: 502, HTML.
  await page.route('**/api/integrations/list', (route) =>
    route.fulfill({
      status: 502,
      contentType: 'text/html',
      body: '<html><body><h1>502 Bad Gateway</h1></body></html>',
    })
  );
  const unanswered = reportOf(page, 'client.request.unanswered');
  const shown = reportOf(page, 'ui.error.shown');
  await page.goto('/launches');

  const first = await unanswered;
  expect(first.status()).toBe(204);
  expect(eventsIn(first.request().postData())).toContainEqual({
    feature: 'client.request.unanswered',
    outcome: 'failed',
    code: 'http_502:GET:_integrations_list',
  });
  const second = await shown;
  expect(eventsIn(second.request().postData())).toContainEqual({
    feature: 'ui.error.shown',
    outcome: 'rejected',
    code: '_launches',
  });
});

test('a request the API answered itself is not reported as unanswered', async ({
  page,
}) => {
  const reports: string[] = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/telemetry/events')) {
      reports.push(req.postData() ?? '');
    }
  });
  await page.goto('/launches');
  await expect(page.getByRole('button', { name: /Add Channel/i }).first()).toBeVisible();
  // Leaving cancels what is still in flight; none of it counts.
  await page.goto('/media');
  await page.waitForTimeout(3000);
  expect(reports.join('\n')).not.toContain('client.request.unanswered');
});

// Three refusals in a row in a customer's composer said only which page they
// were on. The report now says which check refused the post, in our words.
test('a post the composer refuses is reported with the reason, not the text', async ({ page }) => {
  const words = `refused ${Date.now()} `;
  await openComposer(page, 'bluesky', words.repeat(20));
  const shown = reportOf(page, 'ui.error.shown');
  await page.getByRole('button', { name: 'Add to calendar' }).click();
  await expect(page.getByText(/post is too long, please fix it/)).toBeVisible();

  const res = await shown;
  expect(res.status()).toBe(204);
  const body = res.request().postData();
  expect(eventsIn(body)).toContainEqual({
    feature: 'ui.error.shown',
    outcome: 'rejected',
    code: '_launches.bluesky.too_long',
  });
  expect(body).not.toContain('refused');
});

// The timeline of a session: every screen that comes up is reported, and so
// is the tab being left, with the screen that was up and for how long.
test('each screen is reported as it comes up, and the tab being left', async ({ page }) => {
  const sent: { feature: string; outcome: string; code?: string; durationMs?: number }[] = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/telemetry/events') && req.method() === 'POST') {
      sent.push(...eventsIn(req.postData()));
    }
  });
  const views = () => sent.filter((e) => e.feature === 'page.view').map((e) => e.code);

  await page.goto('/launches');
  await expect.poll(views, { timeout: 15_000 }).toEqual(['_launches']);

  // A move inside the app, with no reload.
  await page.goto('/settings');
  await expect.poll(views, { timeout: 15_000 }).toContain('_settings');

  // Somebody switches to another app: the browser hides the tab.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect
    .poll(() => sent.find((e) => e.feature === 'page.left'), { timeout: 15_000 })
    .toMatchObject({ outcome: 'ok', code: '_settings', durationMs: expect.any(Number) });

  // And comes back: the screen is up again.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect
    .poll(() => views().filter((code) => code === '_settings').length, { timeout: 15_000 })
    .toBe(2);
  // Nothing but screen names: no query, no title.
  for (const event of sent.filter((e) => e.feature.startsWith('page.'))) {
    expect(event.code).toMatch(/^[a-z_:-]+$/);
  }
});
