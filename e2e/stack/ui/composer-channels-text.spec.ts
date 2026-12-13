import { expect, Page, test } from '@playwright/test';
import { database, listPosts, signedIn } from '../helpers';
import { USERS } from '../seed';
import { openComposer, watchForErrors } from './ui-helpers';

// One post for several channels: the text they share, a text of its own for
// one of them, the counter that follows both, and a post that repeats.

const BLUESKY = USERS.a.channel.name;
const MASTODON = USERS.a.mastodon.name;

// Bluesky takes 300 characters, Mastodon 500.
const openForBoth = async (page: Page, text: string) => {
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Create Post' }).click();
  await page.getByRole('img', { name: 'bluesky', exact: true }).first().click();
  await page.getByRole('img', { name: 'mastodon', exact: true }).first().click();
  await page.getByRole('textbox').first().click();
  await page.keyboard.insertText(text);
};

const editor = (page: Page) => page.getByRole('textbox').first();
const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first();

test('a channel gets a text of its own, and the others keep the shared one', async ({ page }) => {
  test.setTimeout(60_000);
  const problems = watchForErrors(page);
  const tag = `[stack ui] shared ${Date.now()}`;
  await openForBoth(page, tag);

  // The shared text stands on the channel's tab until it is edited there.
  await tab(page, MASTODON).click();
  await expect(editor(page)).toContainText(tag);
  await page.getByRole('button', { name: 'Edit content', exact: true }).click();
  await editor(page).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' only on Mastodon');

  await tab(page, 'Text for all channels').click();
  await expect(editor(page)).toContainText(tag);
  await expect(editor(page)).not.toContainText('only on Mastodon');

  await page.getByRole('button', { name: 'Save as Draft' }).click();
  await expect(page.getByRole('button', { name: 'Save as Draft' })).toBeHidden();
  const api = await signedIn('a');
  await expect
    .poll(async () =>
      (await listPosts(api))
        .filter((p) => p.content.includes(tag))
        .map((p) => p.content.includes('only on Mastodon'))
        .sort()
    )
    .toEqual([false, true]);
  await api.dispose();
  expect(problems).toEqual([]);
});

test('going back to the shared text asks first and drops the own one', async ({ page }) => {
  test.setTimeout(60_000);
  const tag = `[stack ui] back ${Date.now()}`;
  await openForBoth(page, tag);
  await tab(page, MASTODON).click();
  await page.getByRole('button', { name: 'Edit content', exact: true }).click();
  await editor(page).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' own words');
  await expect(editor(page)).toContainText('own words');

  await page.getByText('Editing a Specific Network').click();
  await page.getByRole('button', { name: 'Yes, go back to global mode' }).click();
  await expect(editor(page)).toContainText(tag);
  await expect(editor(page)).not.toContainText('own words');
  await expect(page.getByRole('button', { name: 'Edit content', exact: true })).toBeVisible();
});

test('the shared counter follows the smallest limit, and a text too long for one channel is stopped there', async ({ page }) => {
  test.setTimeout(60_000);
  await openForBoth(page, 'a'.repeat(300));
  await expect(page.getByText('300/300', { exact: true }).first()).toBeVisible();

  await editor(page).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('b');
  // Bluesky is over its limit, so the next one counts; the list names both.
  const counter = page.getByText('301/500', { exact: true }).first();
  await expect(counter).toBeVisible();
  await counter.hover();
  await expect(page.getByText('301/300', { exact: true }).first()).toBeVisible();

  await page.getByRole('button', { name: 'Add to calendar' }).click();
  await expect(page.getByText(/post is too long, please fix it/).first()).toBeVisible();
  // The composer turns to the channel that has the problem.
  await expect(tab(page, BLUESKY)).toHaveAttribute('aria-pressed', 'true');
});

for (const { pick, days } of [
  { pick: ['Two Weeks'], days: 14 },
  { pick: ['Two Weeks', 'Cancel'], days: null },
]) {
  test(`"Repeat Post Every" with ${pick.join(', then ')} saves ${days ?? 'no repeat'}`, async ({ page }) => {
    test.setTimeout(60_000);
    const text = `[stack ui] repeat ${days} ${Date.now()}`;
    await openComposer(page, 'bluesky', text);
    for (const choice of pick) {
      await page.getByText(/^Repeat Post Every/).click();
      await page.getByText(choice, { exact: true }).last().click();
    }
    await expect(
      page.getByText(days ? 'Repeat Post Every Two Weeks' : 'Repeat Post Every...', { exact: true })
    ).toBeVisible();
    await page.getByRole('button', { name: 'Save as Draft' }).click();
    await expect(page.getByRole('button', { name: 'Save as Draft' })).toBeHidden();

    const db = database();
    try {
      await expect
        .poll(async () =>
          (await db.post.findMany({ where: { content: { contains: text } }, select: { intervalInDays: true } })).map(
            (p) => p.intervalInDays
          )
        )
        .toEqual([days]);
    } finally {
      await db.$disconnect();
    }
  });
}

test('"Repeat Post Every" is chosen from the keyboard, and Escape closes only its list', async ({ page }) => {
  test.setTimeout(60_000);
  await openComposer(page, 'bluesky', `[stack ui] repeat keys ${Date.now()}`);
  const repeat = page.getByRole('button', { name: /^Repeat Post Every/ });
  await repeat.focus();
  await page.keyboard.press('Enter');
  await expect(repeat).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(repeat).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Save as Draft' })).toBeVisible();

  await page.keyboard.press('Enter');
  await expect(repeat).toHaveAttribute('aria-expanded', 'true');
  // Day, two to six days, week.
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('Tab');
  }
  await page.keyboard.press('Enter');
  await expect(repeat).toHaveText('Repeat Post Every Week');
});
