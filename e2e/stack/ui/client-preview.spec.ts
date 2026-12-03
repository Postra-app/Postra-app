import { expect, test } from '@playwright/test';
import { listPosts, signedIn } from '../helpers';
import { USERS } from '../seed';
import { quietSlot } from './ui-helpers';

// The page a client opens from "Share with a client" (docs P3 check,
// 2026-10-09): it showed the client how the post was made (a WEB / API / MCP
// badge meant for staff), and its Close button read "Zamknij" in the UK app.
test('the client preview shows no creation badge, and Close is in English', async ({ page, browser }) => {
  const api = await signedIn('a');
  const content = `[stack ui] client preview ${Date.now()}`;
  const created = await api.post('/posts', {
    data: {
      type: 'draft',
      shortLink: false,
      date: quietSlot(5).toISOString(),
      tags: [],
      posts: [
        {
          type: 'draft',
          integration: { id: USERS.a.channel.id },
          value: [{ content, image: [] }],
          settings: { __type: 'bluesky' },
        },
      ],
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { id, group } = (await listPosts(api)).find((p) => p.content.includes(content))!;

  const client = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const clientPage = await client.newPage();
    await clientPage.goto(`/p/${id}`);
    await expect(clientPage.getByText(content)).toBeVisible();
    await expect(clientPage.getByText('WEB', { exact: true })).toHaveCount(0);

    // The header named the product with an image whose dark lettering was
    // invisible on the dark header, next to a second copy of the icon.
    const home = clientPage.getByRole('link', { name: 'Postra', exact: true });
    await expect(home).toHaveCount(1);
    await expect(home.getByText('Postra', { exact: true })).toBeVisible();
    await expect(home.locator('img')).toHaveCount(1);
    await expect(clientPage.locator('img[src*="postra-logo"]')).toHaveCount(0);

    await page.goto(`/p/${id}?share=true`);
    await expect(page.getByText(content)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
    await expect(page.getByText('Zamknij')).toHaveCount(0);
  } finally {
    await client.close();
    await api.delete(`/posts/${group}`);
    await api.dispose();
  }
});

// Someone signed in to another organisation (the client who made an account to
// comment) got the comment form, and every comment answered "The comment was
// not sent". They now get a sentence instead; the post's own team still gets
// the form.
test('only the post\'s organisation gets the comment form on the preview', async ({ page, browser }) => {
  const api = await signedIn('a');
  const content = `[stack ui] preview comments ${Date.now()}`;
  const created = await api.post('/posts', {
    data: {
      type: 'draft',
      shortLink: false,
      date: quietSlot(5).toISOString(),
      tags: [],
      posts: [
        {
          type: 'draft',
          integration: { id: USERS.a.channel.id },
          value: [{ content, image: [] }],
          settings: { __type: 'bluesky' },
        },
      ],
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { id, group } = (await listPosts(api)).find((p) => p.content.includes(content))!;

  const other = await browser.newContext({ storageState: `${__dirname}/../.auth/b.json` });
  try {
    const otherPage = await other.newPage();
    await otherPage.goto(`/p/${id}`);
    await expect(otherPage.getByText(content)).toBeVisible();
    await expect(otherPage.getByTestId('comments-team-only')).toBeVisible();
    await expect(otherPage.getByPlaceholder('Add a comment...')).toHaveCount(0);

    await page.goto(`/p/${id}`);
    await expect(page.getByText(content)).toBeVisible();
    await expect(page.getByPlaceholder('Add a comment...')).toBeVisible();
    await expect(page.getByTestId('comments-team-only')).toHaveCount(0);
  } finally {
    await other.close();
    await api.delete(`/posts/${group}`);
    await api.dispose();
  }
});

// E2E-11-529: from 1024 px up to the header's 1346 px the page had no side
// padding, so the logo sat on the left edge of the window and the
// publication date on the right one, cut off when the date was long.
test('the preview header keeps a margin at every desktop width', async ({ page }) => {
  const api = await signedIn('a');
  const content = `[stack ui] preview header ${Date.now()}`;
  // A long month and a two-digit hour: the longest date the header shows.
  const date = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 8, 29, 11, 0));
  const created = await api.post('/posts', {
    data: {
      type: 'draft',
      shortLink: false,
      date: date.toISOString(),
      tags: [],
      posts: [
        {
          type: 'draft',
          integration: { id: USERS.a.channel.id },
          value: [{ content, image: [] }],
          settings: { __type: 'bluesky' },
        },
      ],
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { id, group } = (await listPosts(api)).find((p) => p.content.includes(content))!;
  try {
    for (const width of [1100, 1280, 1366, 1496]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/p/${id}?share=true`);
      const dateLine = page.getByText(/^Publication Date:/);
      await expect(dateLine).toContainText('September');
      const box = await page.evaluate(() => {
        const line = [...document.querySelectorAll('div')].find(
          (d) => d.textContent?.trim().startsWith('Publication Date:') && d.children.length <= 2
        )!;
        const home = document.querySelector('a[href="/"]')!;
        return {
          client: document.documentElement.clientWidth,
          dateRight: line.getBoundingClientRect().right,
          homeLeft: home.getBoundingClientRect().left,
        };
      });
      expect(box.homeLeft, `logo at ${width} px`).toBeGreaterThanOrEqual(8);
      expect(box.dateRight, `date at ${width} px`).toBeLessThanOrEqual(box.client - 8);
    }
  } finally {
    await api.delete(`/posts/${group}`);
    await api.dispose();
  }
});
