import { expect, test } from '@playwright/test';
import { database, listPosts, signedIn } from '../helpers';
import { USERS } from '../seed';
import { expandShowMore, quietSlot, weekOf } from './ui-helpers';

// "Ask for approval" from both sides: the author makes the link on the shared
// preview, the client opens it on a phone with no account and answers.
test('the author makes an approval link and the client approves on a 390 px phone', async ({ page, browser }, info) => {
  const api = await signedIn('a');
  const prisma = database();
  const content = `[stack ui] review ${Date.now()}`;
  const created = await api.post('/posts', {
    data: {
      type: 'draft',
      shortLink: false,
      date: quietSlot(6).toISOString(),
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
  const { id } = (await listPosts(api)).find((p) => p.content.includes(content))!;

  const client = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: { width: 390, height: 844 },
    locale: 'en-GB',
    timezoneId: 'Europe/London',
  });
  try {
    // The author: the window, the switch on, the link.
    await page.goto(`/p/${id}?share=true`);
    await page.getByRole('button', { name: 'Ask for approval' }).click();
    await expect(page.getByText('Ask your client to approve this post')).toBeVisible();
    const link = page.getByRole('textbox', { name: 'Ask for approval' });
    await expect(link).toHaveValue(/\/review#[A-Za-z0-9_-]{43}$/);
    await page.getByRole('switch', { name: 'Schedule it when approved' }).click();
    await expect(page.getByRole('switch', { name: 'Schedule it when approved' })).toHaveAttribute('aria-checked', 'true');
    await page.screenshot({ path: info.outputPath('author-dialog.png') });
    const url = new URL(await link.inputValue());

    // The client, signed out: no "Ask for approval" on the shared preview.
    const phone = await client.newPage();
    await phone.goto(`/p/${id}?share=true`);
    await expect(phone.getByText(content)).toBeVisible();
    await expect(phone.getByRole('button', { name: 'Ask for approval' })).toHaveCount(0);

    await phone.goto(`${url.pathname}${url.hash}`);
    await expect(phone.getByRole('heading', { name: 'Please check this post before it goes out' })).toBeVisible();
    await expect(phone.getByText(content)).toBeVisible();
    await expect(phone.getByText(/Where: Bluesky/)).toBeVisible();
    // Nothing runs off the side of the phone.
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await phone.screenshot({ path: info.outputPath('client-before.png'), fullPage: true });

    await phone.getByRole('textbox', { name: 'Your name' }).fill('Sam');
    await phone.getByRole('button', { name: 'Approve' }).click();
    await expect(phone.getByText(/Thank you\. You approved this post\. It will go out on/)).toBeVisible();
    await expect(phone.getByText('Changed your mind? You can change your answer until the post goes out.')).toBeVisible();
    // The date as a British browser writes it, and no second approval.
    await expect(phone.getByText(/It will go out on \w+day \d{1,2} \w+ at \d{2}:\d{2}\./)).toBeVisible();
    await expect(phone.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await phone.screenshot({ path: info.outputPath('client-approved.png'), fullPage: true });
    expect((await prisma.post.findUniqueOrThrow({ where: { id }, select: { state: true } })).state).toBe('QUEUE');

    // Changed mind: notes go back to the author and the post out of the queue.
    await phone.getByRole('button', { name: 'Ask for changes' }).click();
    await phone.getByRole('textbox', { name: 'What should change?' }).fill('Please use the other photo');
    await phone.getByRole('button', { name: 'Send' }).click();
    await expect(phone.getByText(/Thank you\. Your notes have been sent to/)).toBeVisible();
    expect((await prisma.post.findUniqueOrThrow({ where: { id }, select: { state: true } })).state).toBe('DRAFT');

    // The author turns the link off; the client's page says so.
    await page.getByRole('button', { name: 'Turn off link' }).click();
    await page.getByRole('button', { name: 'Turn off link' }).last().click();
    await phone.reload();
    await expect(phone.getByText("This link doesn't work any more. Please ask the person who sent it for a new one.")).toBeVisible();

    // The author sees the answer and the notes next to the button.
    await page.reload();
    const status = page.getByTestId('review-status');
    await expect(status.getByText('Changes asked by Sam')).toBeVisible();
    await expect(status.getByText('“Please use the other photo”')).toBeVisible();

    // The same on the post in the calendar, and the notes in the editor.
    await page.goto(weekOf(quietSlot(6)));
    await expandShowMore(page);
    const tile = page.getByRole('button', { name: /^Open post:/ }).filter({ hasText: content });
    await expect(tile.getByTestId('review-sign')).toHaveText('Changes asked by Sam');
    await tile.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('calendar-sign.png') });
    await tile.click();
    const editor = page.getByTestId('review-sign').filter({ hasText: '“Please use the other photo”' });
    await expect(editor).toContainText('Changes asked by Sam');
    await page.screenshot({ path: info.outputPath('editor-sign.png') });
  } finally {
    await client.close();
    await api.delete(`/posts/${(await listPosts(api)).find((p) => p.content.includes(content))?.group}`);
    await api.dispose();
    await prisma.$disconnect();
  }
});
