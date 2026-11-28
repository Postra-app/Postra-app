import { expect, test } from '@playwright/test';
import { watchForErrors } from './ui-helpers';

// Leaving a chat and coming back showed only the greeting. The history is
// fetched from /copilot/<thread>/list, but CopilotKit also asks the runtime for
// the thread (agent/connect; loadAgentState before 1.50) and replaces the
// messages with what that returns — nothing for a Mastra agent. Whoever answers
// last wins; the route below makes that request answer last, every time, the
// way production did.

const ANSWER = 'Stack AI answer.';

test('a chat opened again shows its messages, and they stay', async ({ page, browserName }) => {
  // In Firefox and WebKit, CopilotKit logs its own requests that the page
  // cancels on leaving ("Load failed", "agent_connect_failed") as errors, so
  // the clean-console check below fails there for a third-party log line.
  test.fixme(browserName !== 'chromium', 'CopilotKit logs requests cancelled by a navigation as errors');
  test.setTimeout(90_000);
  const problems = watchForErrors(page);
  await page.route('**/api/copilot/agent', async (route) => {
    if ((route.request().postData() || '').includes('"agent/connect"')) {
      await new Promise((r) => setTimeout(r, 1_500));
    }
    await route.continue();
  });

  const connected = () =>
    page.waitForResponse(
      (r) => r.url().endsWith('/copilot/agent') && (r.request().postData() || '').includes('"agent/connect"')
    );
  // Only the chat itself: the thread list beside it shows titles, and other
  // specs of the same organisation leave threads titled with the same answer.
  const chat = page.locator('.copilotKitMessages');

  const firstConnect = connected();
  await page.goto('/agents');
  await expect(page).toHaveURL(/\/agents\/[0-9a-f-]{36}$/);
  const chatUrl = page.url();
  const question = `History check ${Date.now()}`;
  const input = page.getByPlaceholder(/Write your (post|message)/);
  // The chat takes no message while it connects to the thread (held back
  // 1.5 s above), as for a person typing straight away.
  await firstConnect;
  await expect(page.locator('[data-copilotkit-in-progress="false"]')).toBeVisible({ timeout: 15_000 });
  await input.fill(question);
  await input.press('Enter');
  await expect(chat.getByText(ANSWER).first()).toBeVisible({ timeout: 30_000 });

  // Another chat ("New chat"; plain /agents now reopens this one), then back.
  await page.goto('/agents?new=1');
  // /agents moves on to the new chat by itself; going back before that move
  // is done races it (Firefox aborts the second navigation).
  await expect(page).toHaveURL(/\/agents\/[0-9a-f-]{36}$/);
  await expect(page).not.toHaveURL(chatUrl);
  const reopened = connected();
  await page.goto(chatUrl);

  await expect(chat.getByText(question)).toBeVisible({ timeout: 15_000 });
  await expect(chat.getByText(ANSWER).first()).toBeVisible();
  // Still there once every load has answered.
  await reopened;
  await page.waitForTimeout(3_000);
  await expect(chat.getByText(question)).toBeVisible();
  await expect(chat.getByText(ANSWER).first()).toBeVisible();
  expect(problems).toEqual([]);
});
