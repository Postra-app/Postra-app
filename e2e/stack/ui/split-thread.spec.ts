import { expect, Page, test } from '@playwright/test';
import { listPosts, signedIn } from '../helpers';
import { USERS } from '../seed';
import { watchForErrors } from './ui-helpers';

// A post too long for a channel with threads becomes a thread there. The
// stand-in model answers with words that are not the customer's, so what is
// saved also proves the server keeps the text.

const BLUESKY = USERS.a.channel.name;
const editor = (page: Page) => page.getByRole('textbox').first();
const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first();
const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('a long post is split for the channel it is too long for, can be undone, and keeps every word', async ({ page }) => {
  test.setTimeout(90_000);
  const problems = watchForErrors(page);
  const tag = `thread ${Date.now()}`;
  const text = [tag, ...Array.from({ length: 6 }, (_, i) => `Sentence ${i + 1} is about the bread we bake every morning.`)].join('. ');
  expect(text.length).toBeGreaterThan(300);
  expect(text.length).toBeLessThan(500);

  await page.goto('/launches');
  await page.getByRole('button', { name: 'Create Post' }).click();
  await page.getByRole('img', { name: 'bluesky', exact: true }).first().click();
  await page.getByRole('img', { name: 'mastodon', exact: true }).first().click();
  await editor(page).click();
  const split = page.getByRole('button', { name: 'Split into a thread' });
  await page.keyboard.insertText('Short enough for both.');
  await expect(split).toBeHidden();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(text);

  // Bluesky takes 300 characters, Mastodon 500: only Bluesky is named,
  // and by its platform: the account's name does not say whose limit it is.
  await expect(page.getByText('Too long for Bluesky. Postra can split it into shorter posts, one after another. Your words stay the same.')).toBeVisible();
  await split.click();
  await expect(page.getByText('Split into a thread: Bluesky (2)')).toBeVisible();
  await expect(split).toBeHidden();
  await tab(page, BLUESKY).click();
  await expect(page.getByRole('textbox')).toHaveCount(2);

  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await undo.click();
  await tab(page, 'Text for all channels').click();
  await expect(editor(page)).toContainText(text);
  await split.click();
  await expect(split).toBeHidden();

  await page.getByRole('button', { name: 'Save as Draft' }).click();
  await expect(page.getByRole('button', { name: 'Save as Draft' })).toBeHidden();
  const api = await signedIn('a');
  const saved = async () => (await listPosts(api)).filter((p) => p.content.includes(tag));
  await expect.poll(async () => (await saved()).length).toBe(2);
  const groups = await Promise.all(
    (await saved()).map(async (p) => (await (await api.get(`/posts/${p.id}`)).json()).posts.map((x: { content: string }) => plain(x.content)))
  );
  expect(groups.map((g) => g.length).sort()).toEqual([1, 2]);
  for (const group of groups) expect(group.join(' ')).toBe(text);
  await api.dispose();
  expect(problems).toEqual([]);
});

test('an empty answer says so and leaves the post as it was', async ({ page }) => {
  test.setTimeout(60_000);
  const text = 'One more line about the bread we bake every single morning. '.repeat(6).trim();
  await page.route('**/posts/separate-posts', (route) =>
    route.fulfill({ status: 201, contentType: 'application/json', body: '{"posts":[]}' })
  );
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Create Post' }).click();
  await page.getByRole('img', { name: 'bluesky', exact: true }).first().click();
  await editor(page).click();
  await page.keyboard.insertText(text);
  await page.getByRole('button', { name: 'Split into a thread' }).click();
  await expect(page.getByText('Could not split the post. Try again in a moment.')).toBeVisible();
  await expect(editor(page)).toContainText(text);
  await expect(page.getByRole('button', { name: 'Split into a thread' })).toBeEnabled();
});
