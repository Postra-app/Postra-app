import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { database, throwawayOrg } from '../helpers';
import { watchForErrors } from './ui-helpers';

// "Prepare a post" in the assistant opens the post editor with the draft.
// With no channel ticked in the side panel (on a phone the panel is hidden,
// so always) the editor never opened: "Opening the editor…" stayed, and the
// page threw reading the channel's picture. The fake model calls the
// browser's manualPosting tool when a message carries
// `stack-manual-posting <channel id>`. Its own organisation: one agent run at
// a time per organisation.

test.use({ storageState: { cookies: [], origins: [] } });

test('the editor opens with the draft when no channel is ticked', async ({ page, context }) => {
  test.setTimeout(90_000);
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 1, provider: 'bluesky' });
  try {
    await context.addCookies((await org.api.storageState()).cookies);
    const problems = watchForErrors(page);
    await page.goto('/agents');
    await expect(page).toHaveURL(/\/agents\/[0-9a-f-]{36}$/);
    const input = page.getByPlaceholder(/Write your (post|message)/);
    await expect(input).toBeVisible();
    await input.fill(`Prepare a post stack-manual-posting ${org.channelIds[0]}`);
    await input.press('Enter');

    const editor = page.getByRole('dialog', { name: 'Post editor' });
    await expect(editor).toBeVisible({ timeout: 30_000 });
    await expect(editor.getByText('Stack post from the assistant').first()).toBeVisible();
    // Full height, as from the calendar: opened at "80%" the editor's middle
    // got no height, and only the header and the button bar showed.
    const viewport = page.viewportSize()!;
    await expect.poll(async () => (await editor.boundingBox())?.height ?? 0).toBeGreaterThan(viewport.height * 0.8);
    // The draft is not saved yet: there is nothing to delete.
    await expect(editor.getByRole('button', { name: 'Delete Post' })).toHaveCount(0);
    expect(problems.filter((p) => /picture|TypeError/.test(p))).toEqual([]);
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

test('a channel that is not connected says so instead of waiting', async ({ page, context }) => {
  test.setTimeout(90_000);
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 1, provider: 'bluesky' });
  try {
    await context.addCookies((await org.api.storageState()).cookies);
    await page.goto('/agents');
    await expect(page).toHaveURL(/\/agents\/[0-9a-f-]{36}$/);
    const input = page.getByPlaceholder(/Write your (post|message)/);
    await input.fill('Prepare a post stack-manual-posting not-a-channel-of-yours');
    await input.press('Enter');
    await expect(page.getByText('That channel is not connected any more')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('dialog', { name: 'Post editor' })).toHaveCount(0);
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

// The model gave the picture an id of its own, and "Edit design" answered
// "This design is no longer in your media library" about a file that is there.
test('a picture in the draft of the assistant opens in the design editor', async ({ page, context }) => {
  test.setTimeout(90_000);
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 1, provider: 'bluesky' });
  try {
    const buffer = await sharp({ create: { width: 400, height: 400, channels: 3, background: '#336699' } }).png().toBuffer();
    const { path } = await (
      await org.api.post('/media/upload-simple', { multipart: { file: { name: 'draft.png', mimeType: 'image/png', buffer } } })
    ).json();
    await context.addCookies((await org.api.storageState()).cookies);
    await page.goto('/agents');
    await expect(page).toHaveURL(/\/agents\/[0-9a-f-]{36}$/);
    const input = page.getByPlaceholder(/Write your (post|message)/);
    await input.fill(`Prepare a post stack-manual-posting ${org.channelIds[0]} stack-picture ${path}`);
    await input.press('Enter');

    const editor = page.getByRole('dialog', { name: 'Post editor' });
    const tile = editor.locator('.sortable-container > div').first();
    await expect(tile).toBeVisible({ timeout: 30_000 });
    const opened = page.waitForResponse((r) => r.url().includes('/media/iTByqfiS3g'));
    await tile.hover();
    await tile.getByRole('button', { name: 'Edit design - open in Studio' }).click();
    expect((await opened).status()).toBe(200);
    await expect(page.getByRole('dialog', { name: 'Edit design' }).locator('canvas').first()).toBeVisible();
    await expect(page.getByText('no longer in your media library')).toHaveCount(0);
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});
