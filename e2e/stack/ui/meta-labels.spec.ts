import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// The labels Meta and YouTube offer on a post, and "Add a thread finisher", from the
// composer's switches to what is saved. The closing post of a thread used to
// be saved nowhere.
test.use({ storageState: { cookies: [], origins: [] } });

const composerFor = async (
  page: import('@playwright/test').Page,
  provider: string,
  text?: string
) => {
  await page.goto('/launches');
  await page.getByRole('button', { name: 'Create Post' }).first().click();
  await page.getByRole('img', { name: provider, exact: true }).first().click();
  // Before the channel's own tab, which locks the shared text.
  if (text) {
    await page.getByRole('textbox').first().click();
    await page.keyboard.type(text);
  }
  await page
    .getByRole('button', { name: `Throwaway ${provider} 0`, exact: true })
    .click();
  await page.getByText(`Throwaway ${provider} 0 Settings`).click();
};

test('threads: the finisher is saved as the last post, with the AI label', async ({ page, context }) => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 15, channels: 1, provider: 'threads' });
  try {
    await context.addCookies((await org.api.storageState()).cookies);
    await composerFor(page, 'threads', 'A thread about bread');
    const editor = page.getByRole('dialog', { name: 'Post editor' });
    await editor.getByRole('switch', { name: 'Add a thread finisher' }).click();
    await editor.getByRole('checkbox', { name: 'Made with AI' }).click();
    await expect(editor.getByRole('checkbox', { name: 'Made with AI' })).toBeChecked();

    const saved = page.waitForRequest((r) => r.method() === 'POST' && /\/posts$/.test(new URL(r.url()).pathname));
    await page.getByRole('button', { name: 'Save as Draft' }).click();
    const [post] = (await saved).postDataJSON().posts;

    expect(post.value).toHaveLength(2);
    expect(post.value[0].content).toContain('A thread about bread');
    expect(post.value[1].content).toContain("That's the end of this thread.");
    expect(post.settings).toMatchObject({ made_with_ai: true });
    expect(post.settings).not.toHaveProperty('active_thread_finisher');

    // And the server keeps both.
    const rows = () =>
      prisma.post.findMany({ where: { integration: { providerIdentifier: 'threads' }, content: { contains: 'the end of this thread' } } });
    await expect.poll(async () => (await rows()).length).toBeGreaterThan(0);
    expect(JSON.parse((await rows())[0].settings || '{}')).toMatchObject({ made_with_ai: true });
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

for (const { provider, partnership } of [
  { provider: 'instagram', partnership: 1 },
  { provider: 'instagram-standalone', partnership: 0 },
  { provider: 'facebook', partnership: 0 },
  { provider: 'youtube', partnership: 0 },
]) {
  test(`${provider}: offers its labels, none of them ticked`, async ({ page, context }) => {
    const prisma = database();
    const org = await throwawayOrg(prisma, { tier: 'ULTIMATE', totalChannels: 15, channels: 1, provider });
    try {
      await context.addCookies((await org.api.storageState()).cookies);
      await composerFor(page, provider);
      await expect(page.getByRole('checkbox', { name: 'Made with AI' })).toBeVisible();
      await expect(page.getByRole('checkbox', { name: 'Made with AI' })).not.toBeChecked();
      await expect(page.getByRole('checkbox', { name: 'Paid partnership' })).toHaveCount(partnership);
    } finally {
      await org.remove();
      await prisma.$disconnect();
    }
  });
}
