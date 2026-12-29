import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

test.use({ storageState: { cookies: [], origins: [] } });

// From the 9th post with a link in a month the composer says that Facebook,
// not Postra, may stop the link from being clickable.
for (const [device, viewport] of [
  ['computer', { width: 1496, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`the 9th Facebook post with a link says so (${device})`, async ({ page, context }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const prisma = database();
    const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 1, provider: 'facebook' });
    try {
      const { id } = await prisma.integration.findFirstOrThrow({ where: { organizationId: org.orgId } });
      // The composer opens on the next free slot, which on the last day of a
      // month is in the next one: both months hold eight.
      const now = new Date();
      await prisma.post.createMany({
        data: [0, 1].flatMap((month) =>
          Array.from({ length: 8 }, (_, i) => ({
            state: 'PUBLISHED' as const,
            organizationId: org.orgId,
            integrationId: id,
            group: `fb-note-${org.orgId}-${month}-${i}`,
            content: '<p>https://example.com/sale</p>',
            publishDate: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + month, 1)),
          }))
        ),
      });
      await context.addCookies((await org.api.storageState()).cookies);
      await page.goto('/launches');
      await page.getByRole('button', { name: 'Create Post' }).first().click();
      const editor = page.getByRole('dialog', { name: 'Post editor' });
      await editor.getByRole('img', { name: 'facebook', exact: true }).first().click();
      await editor.getByRole('textbox').first().click();
      const note = editor.getByRole('note');

      await page.keyboard.insertText('New in the shop. ');
      await page.waitForTimeout(500);
      await expect(note).toHaveCount(0);

      await page.keyboard.insertText('See https://example.com/new');
      await expect(note).toContainText('This is your 9th Facebook post with a link this month.');
      await expect(note).toContainText('This limit is set by Facebook, not by Postra.');
      await expect(note.getByRole('link', { name: 'How the limit works' })).toHaveAttribute('href', '/help#channel-facebook');
      await note.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `e2e/stack/.results/facebook-link-note-${device}.png` });
    } finally {
      await org.remove();
      await prisma.$disconnect();
    }
  });
}
