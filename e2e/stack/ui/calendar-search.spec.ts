import { randomUUID } from 'crypto';
import { expect, test } from '@playwright/test';
import { channelOf, database, signedIn, stateFile } from '../helpers';

// The calendar's search (upstream 52ccf484e): a post from another month is
// found by a word, opens in the editor, and closing the editor leaves the
// search where it was.
test.use({ storageState: stateFile('b') });

test('a post is found by its text, opened and closed, and the search stays', async ({ page }) => {
  const word = `lighthouse${randomUUID().slice(0, 8)}`;
  const at = new Date(Date.now() + 90 * 86_400_000);
  const api = await signedIn('b');
  const res = await api.post('/posts', {
    data: {
      type: 'draft', shortLink: false, date: at.toISOString(), tags: [],
      posts: [{ type: 'draft', integration: { id: channelOf('b') }, value: [{ content: `<p>Our ${word} trip</p>`, image: [] }], settings: { __type: 'bluesky' } }],
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const prisma = database();
  const post = await prisma.post.findFirstOrThrow({ where: { content: { contains: word } } });
  try {
    await page.goto('/launches');
    await page.getByRole('button', { name: 'Search posts' }).click();
    const search = page.getByRole('dialog', { name: 'Search posts' });
    const field = search.getByRole('searchbox', { name: 'Search posts' });
    await expect(field).toBeFocused();
    await expect(search.getByText('Type at least 2 characters to search your posts')).toBeVisible();

    await field.fill(`no-such-${word}`);
    await expect(search.getByText('No posts found')).toBeVisible();

    await field.fill(word.toUpperCase());
    const tile = search.getByRole('button', { name: new RegExp(word) });
    await expect(tile).toBeVisible();

    // The light theme has a light tile: the text was dark on navy.
    const background = () => tile.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await background()).toMatch(/^rgba?\(15, 23, 42/);
    await page.evaluate(() => document.body.classList.replace('dark', 'light'));
    await expect.poll(background).toMatch(/^rgba?\(255, 255, 255/);
    await page.evaluate(() => document.body.classList.replace('light', 'dark'));

    // A date range that ends today leaves it out.
    const to = search.getByLabel('To', { exact: true });
    await to.fill(new Date().toISOString().slice(0, 10));
    await expect(search.getByText('No posts found')).toBeVisible();
    await to.fill('');
    await tile.click();

    const editor = page.getByRole('dialog', { name: 'Post editor' });
    await expect(editor.getByText(word)).not.toHaveCount(0);
    await editor.getByRole('button', { name: 'Close', exact: true }).first().click();
    await expect(editor).toHaveCount(0);
    await expect(field).toHaveValue(word.toUpperCase());
    await expect(tile).toBeVisible();

    // Deleted from the results, it leaves them.
    await tile.hover();
    await search.getByRole('button', { name: 'Delete Post' }).click();
    await page.getByRole('button', { name: /yes, delete it/i }).click();
    await expect(search.getByText('No posts found')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(search).toHaveCount(0);
  } finally {
    await api.delete(`/posts/${post.group}`);
    await api.dispose();
    await prisma.$disconnect();
  }
});
