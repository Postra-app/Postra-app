import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// A trial waits an hour after signup before it can use AI. The composer's AI
// Image and AI Video said so only after a click, as a refusal: the first
// thing a new customer tried failed twice. The buttons now show a lock and
// the time the hour ends, and a click says when instead of asking the server.

test('a trial in its first hour sees when AI unlocks before it clicks', async ({ browser }) => {
  const prisma = database();
  const trial = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 5, channels: 1, isTrailing: true });
  try {
    const signedUp = new Date(Date.now() - 10 * 60_000);
    await prisma.user.update({ where: { id: trial.userId }, data: { createdAt: signedUp } });
    const unlocks = new Date(signedUp.getTime() + 60 * 60_000).toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Europe/London',
    });

    const context = await browser.newContext({
      baseURL: 'http://localhost:54000',
      locale: 'en-GB',
      timezoneId: 'Europe/London',
    });
    await context.addCookies((await trial.api.storageState()).cookies);
    const page = await context.newPage();
    const asked: string[] = [];
    page.on('request', (req) => {
      if (/generate-image|generate-video|video\/function/.test(req.url())) asked.push(req.url());
    });
    await page.goto('/launches');
    await page.getByRole('button', { name: 'Create Post' }).click();

    const image = page.getByRole('button', { name: `AI Image, unlocks at ${unlocks}` });
    await expect(image).toBeVisible();
    await expect(image).toContainText(unlocks);
    await image.click();
    await expect(page.getByText(`AI tools unlock at ${unlocks}, one hour after signup.`)).toBeVisible();
    // no window to fill in, no request to refuse
    await expect(page.getByPlaceholder('Describe the image you want to generate')).toHaveCount(0);
    expect(asked).toEqual([]);

    // Every other AI control in the composer says it before a click too.
    await page.getByRole('textbox').first().click();
    await page.keyboard.type('A post long enough for the AI tools to offer themselves');
    await expect(page.getByTestId('ai-lock').first()).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp(`^🎯 Check tone\\s*, unlocks at ${unlocks}$`) })).toBeVisible();
    const edits: string[] = [];
    page.on('request', (req) => {
      if (/ai-edit|suggest-hashtags|brand-voice-check|ai-chat/.test(req.url())) edits.push(req.url());
    });
    await page.getByRole('button', { name: 'Shorten', exact: true }).click();
    await expect(page.getByText(`AI tools unlock at ${unlocks}, one hour after signup.`).first()).toBeVisible();
    await page.getByRole('button', { name: 'Open the AI assistant' }).click();
    await expect(page.getByRole('button', { name: new RegExp(`^Send\\s*, unlocks at ${unlocks}$`) })).toBeVisible();
    expect(edits).toEqual([]);

    // The post generator in the calendar and the agent page.
    await page.goto('/launches');
    await expect(page.getByRole('button', { name: `Generate Posts, unlocks at ${unlocks}` })).toBeVisible();
    await page.goto('/agents');
    await expect(page.getByRole('note').filter({ hasText: `AI tools unlock at ${unlocks}, one hour after signup.` })).toBeVisible();
    await context.close();
  } finally {
    await trial.remove();
    await prisma.$disconnect();
  }
});

test('after the hour, or on a paid plan, the buttons are plain', async ({ browser }) => {
  const prisma = database();
  const paid = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 5, channels: 1 });
  try {
    await prisma.user.update({ where: { id: paid.userId }, data: { createdAt: new Date() } });
    const context = await browser.newContext({ baseURL: 'http://localhost:54000', locale: 'en-GB' });
    await context.addCookies((await paid.api.storageState()).cookies);
    const page = await context.newPage();
    await page.goto('/launches');
    await page.getByRole('button', { name: 'Create Post' }).click();
    await expect(page.getByRole('button', { name: 'AI Image', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'AI Image', exact: true }).click();
    await expect(page.getByPlaceholder('Describe the image you want to generate')).toBeVisible();
    await context.close();
  } finally {
    await paid.remove();
    await prisma.$disconnect();
  }
});
