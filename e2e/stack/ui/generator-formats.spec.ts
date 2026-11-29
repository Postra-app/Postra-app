import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// Generate Posts offered "A thread with short posts" to a workspace with only
// Instagram, where the later parts become comments without their pictures,
// and charged a picture for every part. Thread formats are offered where a
// channel has threads, and a picture goes with the first part only.

test.use({ storageState: { cookies: [], origins: [] } });

const openGenerator = async (page: import('@playwright/test').Page) => {
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Generate Posts' }).click();
  return page.getByRole('dialog', { name: 'Generate Posts' });
};

test('with Instagram only, Generate Posts offers no thread', async ({ page, context }) => {
  const prisma = database();
  const owner = await throwawayOrg(prisma, {
    tier: 'PRO',
    totalChannels: 5,
    channels: 1,
    provider: 'instagram-standalone',
  });
  try {
    await context.addCookies((await owner.api.storageState()).cookies);
    const dialog = await openGenerator(page);
    const format = dialog.getByLabel('Output format');
    await expect(format.locator('option')).toHaveText(['Short post', 'Long post']);
    await dialog.getByText('Add pictures?').click();
    await expect(dialog).toContainText('One image credit: the picture goes with the first part.');
    await expect(dialog).not.toContainText('one per part');
  } finally {
    await owner.remove();
    await prisma.$disconnect();
  }
});

test('with a channel that has threads, the thread formats say where they apply', async ({ page, context }) => {
  const prisma = database();
  const owner = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 1, provider: 'bluesky' });
  try {
    await context.addCookies((await owner.api.storageState()).cookies);
    const dialog = await openGenerator(page);
    const format = dialog.getByLabel('Output format');
    await expect(format.locator('option')).toHaveText([
      'Short post',
      'Long post',
      'A thread with short posts',
      'A thread with long posts',
    ]);
    await expect(dialog).not.toContainText('Threads: X, Threads, Bluesky, Mastodon');
    await format.selectOption('thread_short');
    await expect(dialog).toContainText('Threads: X, Threads, Bluesky, Mastodon');
  } finally {
    await owner.remove();
    await prisma.$disconnect();
  }
});
