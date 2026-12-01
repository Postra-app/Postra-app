import { expect, test } from '@playwright/test';
import { createDraft, database, signedIn, stateFile } from '../helpers';

// Deleting a channel or a post in Postra deletes nothing on the platform.
// The questions said "Are you sure you want to delete this post?" and "from
// Postra ... the platform", which read as deleting it on Bluesky or Threads
// too. They now name the Postra calendar and the platform. Organisation B,
// whose one channel is Bluesky; every dialog is answered "No".
test.use({ storageState: stateFile('b') });

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const weekOf = (day: Date) => {
  const monday = new Date(day);
  monday.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  const sunday = new Date(monday.getTime() + 6 * 86_400_000);
  return `/launches?display=week&startDate=${isoDay(monday)}&endDate=${isoDay(sunday)}`;
};

test('deleting a channel says it leaves the Postra calendar and stays on the platform', async ({ page }) => {
  await page.goto('/launches');
  await page
    .getByText('Stack Bluesky B', { exact: true })
    .locator('xpath=ancestor::*[.//*[@aria-label="Channel options"]][1]')
    .getByRole('button', { name: 'Channel options' })
    .click();
  await page.getByText('Delete', { exact: true }).click();
  await expect(
    page.getByText(
      'Delete this channel from Postra? Its posts are removed from your Postra calendar, scheduled and past, and scheduled ones will not go out. Nothing is deleted on Bluesky: posts already published stay there. This cannot be undone.'
    )
  ).toBeVisible();
  await page.getByRole('button', { name: 'No, cancel!' }).click();
  await expect(page.getByText('Stack Bluesky B', { exact: true })).toBeVisible();
});

test('deleting a post says it leaves the Postra calendar; a published one stays on the platform', async ({ page }) => {
  const api = await signedIn('b');
  const prisma = database();
  // A random hour two days ahead, so the post does not share an hour cell
  // with the posts other specs give organisation B at the default slot.
  // 01:00-21:59 UTC is the same date in UTC and in the calendar's
  // Europe/London (UTC+0 or +1), so weekOf() picks the week it shows in.
  const day = new Date(Date.now() + 2 * 86_400_000);
  day.setUTCHours(1 + Math.floor(Math.random() * 21), Math.floor(Math.random() * 60), 0, 0);
  const text = `Postra calendar only ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const post = await createDraft(api, 'b', text, day);
  try {
    await page.goto(weekOf(day));
    const tile = page.getByText(text).first();
    await expect(tile).toBeVisible();
    // This post's own Delete button, shown only while its tile is hovered
    // (`hidden group-hover:block`): the organisation has other posts that
    // week, each with its own.
    const card = tile.locator('xpath=ancestor::*[.//button[@aria-label="Delete Post"]][1]');
    const del = card.locator('button[aria-label="Delete Post"]');
    // When the calendar renders the tile again after the hover (posts loading
    // in, another spec adding one), the new tile is not under the pointer
    // until the mouse moves, the button stays hidden and a plain click waits
    // for it until the test times out. Hover and click again together.
    const openDelete = () =>
      expect(async () => {
        await card.hover();
        await del.click({ timeout: 2_000 });
      }).toPass({ timeout: 15_000 });
    await openDelete();
    await expect(
      page.getByText('Delete this post from your Postra calendar? It will not be published.')
    ).toBeVisible();
    await page.getByRole('button', { name: 'No, cancel!' }).click();

    await prisma.post.updateMany({ where: { group: post.group }, data: { state: 'PUBLISHED' } });
    await page.reload();
    await expect(tile).toBeVisible();
    await openDelete();
    await expect(
      page.getByText(
        'Delete this post from your Postra calendar? It stays on Bluesky: to remove it there, delete it in Bluesky.'
      )
    ).toBeVisible();
    await page.getByRole('button', { name: 'No, cancel!' }).click();
    await expect(tile).toBeVisible();
  } finally {
    await prisma.post.updateMany({ where: { group: post.group }, data: { deletedAt: new Date() } });
    await prisma.$disconnect();
    await api.dispose();
  }
});
