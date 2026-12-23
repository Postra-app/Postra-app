import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { database, throwawayOrg } from '../helpers';

// Brand colours "without the manual work": the welcome window reads them from
// the picture of the first connected channel and offers them with one button.
test.use({ storageState: { cookies: [], origins: [] } });

const withPicture = async (background: string) => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 1 });
  // A logo: a red disc on a dark square.
  const disc = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><circle cx="160" cy="160" r="130" fill="#e11d48"/></svg>'
  );
  const buffer = await sharp({ create: { width: 320, height: 320, channels: 3, background } })
    .composite(background === '#111827' ? [{ input: disc }] : [])
    .png()
    .toBuffer();
  const { path } = await (
    await org.api.post('/media/upload-simple', {
      multipart: { file: { name: 'avatar.png', mimeType: 'image/png', buffer } },
    })
  ).json();
  await prisma.integration.update({ where: { id: org.channelIds[0] }, data: { picture: path } });
  return { prisma, org };
};

test('the welcome window offers the colours of the channel picture and saves them', async ({ page, context }) => {
  const { prisma, org } = await withPicture('#111827');
  try {
    expect(await (await org.api.get('/brand-kit')).text()).toBe('');
    await context.addCookies((await org.api.storageState()).cookies);
    await page.goto('/launches?onboarding=true');

    const use = page.getByRole('button', { name: 'Use these colours' });
    await expect(use).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Your brand colours')).toBeVisible();
    const primary = await page.getByTestId('brand-colour-primaryColor').getAttribute('title');
    // The disc, give or take the rounding of a 64 px sample.
    expect(primary).toMatch(/^#[d-e][0-9a-f]1[0-9a-f][3-5][0-9a-f]$/);

    await use.click();
    await expect(page.getByRole('status')).toContainText('Brand Kit');
    await expect(use).toHaveCount(0);

    const kit = await (await org.api.get('/brand-kit')).json();
    expect(kit.primaryColor).toBe(primary);
    expect(kit.textColor).toBe('#ffffff');

    // Chosen once: the offer does not come back.
    await page.reload();
    await expect(page.getByText('Connected Channels')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Your brand colours')).toHaveCount(0);
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

test('a grey picture gets no offer', async ({ page, context }) => {
  const { prisma, org } = await withPicture('#8a8a8a');
  try {
    await context.addCookies((await org.api.storageState()).cookies);
    const kitRead = page.waitForResponse((r) => r.url().endsWith('/brand-kit'));
    await page.goto('/launches?onboarding=true');
    await expect(page.getByText('Connected Channels')).toBeVisible({ timeout: 20_000 });
    await kitRead;
    await page.waitForTimeout(1500);
    await expect(page.getByText('Your brand colours')).toHaveCount(0);
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});
