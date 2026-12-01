import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// Settings → Sign-in methods. The stack has no Google, so the Google way in is
// written to the database as signing in with Google would write it; what is
// tested is what the person sees and can do with it: the list, removing one
// while another way in is left, never the last one, connecting Google (the
// link carries a connect state) and the mail link for a password.
test.use({ storageState: { cookies: [], origins: [] } });

test('the list, removing Google while a password is left, and the Connect button', async ({
  page,
  context,
}) => {
  const prisma = database();
  const owner = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
  try {
    const identity = await prisma.userIdentity.create({
      data: {
        userId: owner.userId,
        provider: 'GOOGLE',
        sub: `stack-google-${owner.userId}`,
        email: 'owner.google@gmail.com',
      },
    });
    await context.addCookies((await owner.api.storageState()).cookies);
    await page.goto('/settings');

    const card = page.getByTestId('sign-in-methods');
    await expect(card.getByText('Sign-in methods', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(card.getByTestId('sign-in-method-password')).toContainText(owner.email);
    // A password is there, so there is no "Set a password".
    await expect(card.getByRole('button', { name: 'Set a password' })).toHaveCount(0);
    const google = card.getByTestId('sign-in-method-google');
    await expect(google).toContainText('owner.google@gmail.com');

    await google.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByText('Google was removed.')).toBeVisible();
    await expect(card.getByTestId('sign-in-method-google')).toHaveCount(0);
    expect(await prisma.userIdentity.findUnique({ where: { id: identity.id } })).toBeNull();

    // Not connected now: Connect asks the backend for Google's sign-in page
    // with a state that brings the browser back to Settings.
    const connect = card.getByTestId('sign-in-method-connect-google');
    await expect(connect).toContainText('Not connected');
    const link = await owner.api.get('/user/sign-in-methods/google/link');
    expect(link.status(), await link.text()).toBe(200);
    const state = new URL((await link.json()).link).searchParams.get('state');
    expect(state).toMatch(/^auth-link-[0-9a-f]{32}$/);

    // An account with a password changes it the usual way.
    const withPassword = await owner.api.post('/user/sign-in-methods/password');
    expect(withPassword.status()).toBe(409);
  } finally {
    await owner.remove();
    await prisma.$disconnect();
  }
});

test('the only way in cannot be removed, and an account without a password gets the link by mail', async ({
  page,
  context,
}) => {
  const prisma = database();
  const owner = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
  try {
    await context.addCookies((await owner.api.storageState()).cookies);
    // An account made with Google: no password, one Google way in.
    await prisma.user.update({
      where: { id: owner.userId },
      data: { password: null, providerName: 'GOOGLE', providerId: `stack-google-${owner.userId}` },
    });
    const identity = await prisma.userIdentity.create({
      data: {
        userId: owner.userId,
        provider: 'GOOGLE',
        sub: `stack-google-${owner.userId}`,
        email: owner.email,
      },
    });
    await page.goto('/settings');

    const card = page.getByTestId('sign-in-methods');
    await expect(card.getByTestId('sign-in-method-password')).toContainText('No password yet', {
      timeout: 20_000,
    });
    await expect(
      card.getByTestId('sign-in-method-google').getByRole('button', { name: 'Remove' })
    ).toBeDisabled();
    // The API refuses it too.
    const refused = await owner.api.delete(`/user/sign-in-methods/${identity.id}`);
    expect(refused.status()).toBe(409);
    expect(await prisma.userIdentity.findUnique({ where: { id: identity.id } })).not.toBeNull();

    // The stack sends no mail (no provider), so the honest answer is the
    // error, not "sent": the request reached the mail step, which an account
    // with a password never does (409, first test).
    await card.getByRole('button', { name: 'Set a password' }).click();
    await expect(
      page.getByText('We could not send the email. Please try again later.')
    ).toBeVisible();
    await expect(page.getByText(/We sent a link to set a password/)).toHaveCount(0);
  } finally {
    await owner.remove();
    await prisma.$disconnect();
  }
});

test('back from Google with a state of another account: refused, nothing connected', async ({
  page,
  context,
}) => {
  const prisma = database();
  const owner = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
  try {
    await context.addCookies((await owner.api.storageState()).cookies);
    // The callback page sends a connect state to Settings, which finishes it;
    // this one was never issued, so Settings says so and the code leaves the
    // address.
    await page.goto('/integrations/social/youtube?state=auth-link-0123456789abcdef0123456789abcdef&code=forged');
    await expect(page).toHaveURL(/\/settings$/, { timeout: 20_000 });
    await expect(page.getByText('This link has expired. Please try connecting again.')).toBeVisible();
    expect(await prisma.userIdentity.count({ where: { userId: owner.userId } })).toBe(0);
  } finally {
    await owner.remove();
    await prisma.$disconnect();
  }
});
