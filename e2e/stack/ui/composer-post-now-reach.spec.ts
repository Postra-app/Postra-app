import { expect, test } from '@playwright/test';
import { openComposer } from './ui-helpers';

// "Post now" showed only while a mouse hovered the button: from the keyboard
// it stayed display:none, and on a touch screen a tap on the button scheduled
// the post at once. The arrow is now a button of its own that opens it, and
// keyboard focus inside the group shows it too. Nothing is published here.
test('Post now shows when the button has keyboard focus', async ({ page }) => {
  await openComposer(page, 'mastodon', `[stack ui] post now keys ${Date.now()}`);
  const postNow = page.getByTestId('post-now');
  await page.mouse.move(5, 5);
  await expect(postNow).toBeHidden();

  await page.getByRole('button', { name: 'Add to calendar' }).focus();
  await expect(postNow).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'More publishing options' })).toBeFocused();
  await expect(postNow).toBeVisible();
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true });

  test('tapping the arrow opens Post now instead of scheduling', async ({ page }) => {
    await openComposer(page, 'mastodon', `[stack ui] post now tap ${Date.now()}`);
    const postNow = page.getByTestId('post-now');
    const arrow = page.getByRole('button', { name: 'More publishing options' });
    await page.mouse.move(5, 5);
    await page.getByRole('textbox').first().focus();
    await expect(postNow).toBeHidden();
    await expect(arrow).toHaveAttribute('aria-expanded', 'false');

    await arrow.tap();
    await expect(arrow).toHaveAttribute('aria-expanded', 'true');
    await expect(postNow).toBeVisible();
    // The composer is still open: nothing was scheduled.
    await expect(page.getByRole('button', { name: 'Add to calendar' })).toBeVisible();
  });
});

// The assistant's panel sits right above the button. "Post now" used to
// unfold under a cursor on its way from the assistant's icon to the message
// field, on top of that field, and the click meant for the chat published the
// post. With the panel open it now opens from its arrow only.
test('with the assistant open, a passing cursor does not unfold Post now over the message field', async ({ page }) => {
  await openComposer(page, 'mastodon', `[stack ui] post now chat ${Date.now()}`);
  const postNow = page.getByTestId('post-now');
  const arrow = page.getByRole('button', { name: 'More publishing options' });
  await page.getByRole('button', { name: 'Open the AI assistant' }).click();
  const field = page
    .getByRole('dialog', { name: '✨ AI Assistant' })
    .getByRole('textbox', { name: 'Message to the assistant' });
  await expect(field).toBeVisible();

  const add = await page.getByRole('button', { name: 'Add to calendar' }).boundingBox();
  const box = await field.boundingBox();
  // Over the button, as on the way up from the icon, then on to the field.
  await page.mouse.move(add!.x + add!.width / 2, add!.y + add!.height / 2);
  await expect(postNow).toBeHidden();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  await page.mouse.move(x, y, { steps: 5 });
  const hit = await page.evaluate(
    ([px, py]) => document.elementFromPoint(px, py)?.closest('[data-testid="post-now"]') !== null,
    [x, y]
  );
  expect(hit).toBe(false);
  await page.mouse.click(x, y);
  await expect(field).toBeFocused();
  // The composer is still open: nothing was published.
  await expect(page.getByRole('button', { name: 'Add to calendar' })).toBeVisible();

  // The arrow still opens it on purpose, and closing the panel brings hover back.
  await arrow.click();
  await expect(postNow).toBeVisible();
  await arrow.click();
  await expect(postNow).toBeHidden();
  await page.getByRole('button', { name: 'Close the assistant' }).last().click();
  await page.mouse.move(add!.x + add!.width / 2, add!.y + add!.height / 2);
  await expect(postNow).toBeVisible();
});
