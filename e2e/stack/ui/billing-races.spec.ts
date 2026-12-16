import { expect, test } from '@playwright/test';

// Billing page answers that arrive late or twice. The stack has no Stripe:
// routes answer.

// /billing/cancel toggles: a second press of "Reactivate subscription" while
// the first request ran cancelled the subscription again, under a
// "reactivated" message.
test('more presses of Reactivate while it runs do not cancel again', async ({ page }) => {
  const cancelAt = new Date(Date.now() + 20 * 86_400_000).toISOString();
  await page.route('**/api/user/subscription', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, subscription: { ...body.subscription, cancelAt } } });
  });
  const cancels: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/billing/cancel', async (route) => {
    cancels.push(route.request().method());
    await held;
    await route.fulfill({ json: { cancel_at: null } });
  });
  await page.goto('/billing');
  const reactivate = page.getByRole('button', { name: 'Reactivate subscription' });
  await reactivate.click();
  await expect.poll(() => cancels.length).toBe(1);
  // More presses while the first request is still out. The second used to
  // release the first one's guard, and the third went through.
  await reactivate.press('Enter');
  await reactivate.press('Enter');
  await reactivate.press('Enter');
  release();
  await expect(page.getByText('Subscription reactivated successfully')).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(cancels).toEqual(['POST']);
});

// The monthly quote is the page's first; switched to yearly before it came
// back, the late monthly answer replaced the yearly "Pay Today".
test('a late monthly quote does not replace the yearly one', async ({ page }) => {
  test.setTimeout(90_000);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let monthlyOut = 0;
  await page.route('**/api/billing/prorate', async (route) => {
    const { period } = route.request().postDataJSON();
    if (period === 'MONTHLY') {
      monthlyOut++;
      await held;
      return route.fulfill({ json: { price: 11.11, renewsOn: '2026-12-09T09:35:51.000Z' } });
    }
    return route.fulfill({ json: { price: 222.22, renewsOn: '2026-12-09T09:35:51.000Z' } });
  });
  await page.goto('/billing');
  await expect.poll(() => monthlyOut, { timeout: 20_000 }).toBeGreaterThan(0);
  await page.getByRole('switch', { name: 'Bill yearly' }).click();
  await expect(page.getByText('(Pay Today £222.22)').first()).toBeVisible();
  const late = page.waitForResponse((r) => r.url().endsWith('/api/billing/prorate') && r.request().postDataJSON().period === 'MONTHLY');
  release();
  await late;
  await page.waitForTimeout(1_000);
  await expect(page.getByText('(Pay Today £11.11)')).toHaveCount(0);
  await expect(page.getByText('(Pay Today £222.22)').first()).toBeVisible();
});

// After a failed payment a cancellation ends the plan at once. The question
// read like any other, and the page kept showing the plan afterwards.
for (const endsNow of [true, false]) {
  test(`the cancel question ${endsNow ? 'says the plan ends now after a failed payment' : 'stays as it was while the plan is paid'}`, async ({ page }) => {
    await page.route('**/api/billing/check-discount', (route) => route.fulfill({ json: { offerCoupon: false } }));
    await page.route('**/api/billing/cancel', (route) =>
      route.fulfill({
        json:
          route.request().method() === 'GET'
            ? { endsNow }
            : { cancel_at: new Date(Date.now() + (endsNow ? 0 : 20 * 86_400_000)).toISOString(), ...(endsNow ? { immediate: true } : {}) },
      })
    );
    await page.goto('/billing');
    await page.getByRole('button', { name: 'Cancel subscription', exact: true }).click();
    const unpaid = page.getByText('Your last payment did not go through, so your plan ends as soon as you cancel.');
    if (endsNow) {
      await expect(unpaid).toBeVisible();
    } else {
      await expect(page.getByText('Are you sure you want to cancel your subscription?')).toBeVisible();
      await expect(unpaid).toHaveCount(0);
    }
    await page.getByRole('button', { name: 'Yes, cancel' }).click();
    await page.getByRole('textbox').last().fill('Testing the cancellation question on the stack');
    const reloaded = page.waitForEvent('load', { timeout: 10_000 }).then(() => true, () => false);
    await page.getByRole('button', { name: 'Cancel Subscription', exact: true }).click();
    if (endsNow) {
      expect(await reloaded, 'the app loads again without the plan').toBe(true);
    } else {
      await expect(page.getByText('Subscription set to canceled successfully')).toBeVisible();
    }
  });
}
