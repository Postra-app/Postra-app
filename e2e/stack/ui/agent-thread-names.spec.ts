import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { database } from '../helpers';
import { USERS } from '../seed';

// A chat is titled after its first answer. Until then its entry in the chat
// list was a link with no text, so a screen reader announced only "link"
// (axe link-name, seen in Firefox when a chat was still untitled).
test('an untitled chat in the list still has a name', async ({ page }) => {
  const prisma = database();
  const org = await prisma.organization.findFirstOrThrow({ where: { name: USERS.a.org } });
  const id = randomUUID();
  // Mastra reads the ...Z columns, which default to the current time.
  const at = new Date('2026-03-04T10:05:00Z');
  await prisma.$executeRaw`INSERT INTO mastra_threads (id, "resourceId", title, metadata, "createdAt", "updatedAt", "createdAtZ", "updatedAtZ") VALUES (${id}, ${org.id}, '', NULL, ${at}, ${at}, ${at}, ${at})`;
  try {
    await page.goto('/agents');
    const link = page.locator(`a[href="/agents/${id}"]`);
    await expect(link).toBeVisible();
    await expect(link).toHaveAccessibleName(/\S/);
    await expect(link).toContainText('4 Mar 2026');
  } finally {
    await prisma.$executeRaw`DELETE FROM mastra_threads WHERE id = ${id}`;
    await prisma.$disconnect();
  }
});

// A chat can be named from the list, to find it again among many; Escape
// keeps the old name.
test('a chat is renamed from the list, and Escape keeps the old name', async ({ page }) => {
  const prisma = database();
  const org = await prisma.organization.findFirstOrThrow({ where: { name: USERS.a.org } });
  const id = randomUUID();
  const at = new Date();
  await prisma.$executeRaw`INSERT INTO mastra_threads (id, "resourceId", title, metadata, "createdAt", "updatedAt") VALUES (${id}, ${org.id}, 'Generated title', NULL, ${at}, ${at})`;
  try {
    await page.goto(`/agents/${id}`);
    const link = page.locator(`a[href="/agents/${id}"]`);
    await expect(link).toHaveText('Generated title');
    const row = link.locator('xpath=..');
    await row.getByRole('button', { name: 'Rename chat' }).click();
    const field = page.getByRole('textbox', { name: 'Chat name' });
    await field.fill('Will not stay');
    await field.press('Escape');
    await expect(link).toHaveText('Generated title');

    await row.getByRole('button', { name: 'Rename chat' }).click();
    await field.fill('Christmas dog for Instagram');
    await field.press('Enter');
    await expect(link).toHaveText('Christmas dog for Instagram');
    await page.reload();
    await expect(page.locator(`a[href="/agents/${id}"]`)).toHaveText('Christmas dog for Instagram');
  } finally {
    await prisma.$executeRaw`DELETE FROM mastra_threads WHERE id = ${id}`;
    await prisma.$disconnect();
  }
});
