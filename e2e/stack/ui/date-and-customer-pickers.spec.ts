import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// The two controls built on Mantine: the composer's publish date (a calendar
// and a time field) and the customer field of a channel (an autocomplete).
// Kept working across the move from Mantine 5 to 9, which replaced both
// (Calendar → DatePicker, TimeInput → TimePicker) and needs its provider and
// CSS. The browser runs en-GB, so dates read DD/MM/YYYY and time is 24 h.

// Tagged for Safari: WebKit moved the caret to the click point after Mantine
// had selected the hour, so typed digits went into the middle of "06".
test('the publish date takes a day from the calendar and a time from the field @safari', async ({ page }) => {
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Create Post' }).first().click();
  const date = page.getByRole('button', { name: /^Publish date: / });
  await date.click();
  const picker = page.getByRole('dialog', { name: 'Publish date' });
  await expect(picker).toBeVisible();

  // The month shown is the post's. Its 28th exists in every month; the last
  // "28" is this month's (earlier ones can be last month's, shown greyed).
  const shown = (await date.getAttribute('aria-label'))!.match(/(\d{2})\/(\d{2})\/(\d{4})/)!;
  await picker.locator('button', { hasText: /^28$/ }).last().click();

  const hours = picker.getByRole('spinbutton').first();
  await hours.click();
  // Both digits selected, wherever in the field the click landed: the first
  // key then replaces the hour instead of joining it.
  await expect
    .poll(() => hours.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]))
    .toEqual([0, 2]);
  await page.keyboard.type('1435');

  await picker.getByRole('button', { name: 'Close' }).click();
  await expect(picker).toBeHidden();
  await expect(date).toHaveAccessibleName(`Publish date: 28/${shown[2]}/${shown[3]} 14:35`);
});

test.describe('in its own organisation', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('a channel is moved to a customer picked from the suggestions', async ({ page }) => {
    const prisma = database();
    const org = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 5, channels: 2 });
    try {
      // Suggestions are customers that still have a channel: the second one.
      await prisma.customer.create({
        data: {
          orgId: org.orgId,
          name: 'Bluebird Café',
          integrations: { connect: { id: org.channelIds[1] } },
        },
      });
      await page.context().addCookies((await org.api.storageState()).cookies);
      await page.goto('/launches');

      const channel = 'Throwaway bluesky 0';
      await page
        .getByText(channel, { exact: true })
        .locator('xpath=ancestor::*[.//*[@aria-label="Channel options"]][1]')
        .getByRole('button', { name: 'Channel options' })
        .click();
      await page.getByText('Move / add to customer', { exact: true }).click();

      const field = page.getByRole('combobox', { name: 'Select Customer' });
      await field.fill('Blue');
      await page.getByRole('option', { name: 'Bluebird Café' }).click();
      await expect(field).toHaveValue('Bluebird Café');
      await page.getByRole('button', { name: 'Save', exact: true }).click();

      await expect
        .poll(async () =>
          (
            await prisma.integration.findUnique({
              where: { id: org.channelIds[0] },
              select: { customer: { select: { name: true } } },
            })
          )?.customer?.name
        )
        .toBe('Bluebird Café');
    } finally {
      await org.remove();
      await prisma.$disconnect();
    }
  });
});
