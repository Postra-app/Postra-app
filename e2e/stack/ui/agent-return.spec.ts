import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// Leaving the agent for Media and coming back opened a new, empty chat, so the
// chat with the generated picture looked lost until it was found in the list.
// Now the agent page opens the last chat of this person and workspace; "New
// chat" starts a new one, and signing out forgets the last one.
test.use({ storageState: { cookies: [], origins: [] } });

const chatId = (url: string) => /\/agents\/([0-9a-f-]{36})$/.exec(url)?.[1];

test('coming back to the agent opens the last chat; New chat and signing out start a new one', async ({ page, context }) => {
  test.setTimeout(90_000);
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
  try {
    await context.addCookies((await org.api.storageState()).cookies);

    await page.goto('/agents');
    await expect(page).toHaveURL(/\/agents\/[0-9a-f-]{36}$/);
    const first = chatId(page.url())!;

    // To Media and back through the menu.
    await page.goto('/media');
    await page.getByRole('link', { name: 'Agent', exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`/agents/${first}$`));

    // "New chat" starts another, and that one is now the last.
    await page.getByRole('link', { name: 'New chat' }).first().click();
    // Through /agents?new=1 (no id yet) to the new chat's id.
    await expect.poll(() => {
      const id = chatId(page.url());
      return !!id && id !== first;
    }).toBe(true);
    const second = chatId(page.url())!;
    await page.goto('/launches');
    await page.goto('/agents');
    await expect(page).toHaveURL(new RegExp(`/agents/${second}$`));

    // Signing out forgets it.
    await page.goto('/settings');
    await page.getByRole('button', { name: 'Logout from Postra' }).click();
    await page.getByRole('button', { name: 'Yes logout' }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/settings'));
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('postra-agent-last:')))).toEqual([]);
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});
