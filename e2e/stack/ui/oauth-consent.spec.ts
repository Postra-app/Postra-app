import { expect, test } from '@playwright/test';
import { createHash, randomBytes } from 'crypto';
import { anonymous } from '../helpers';
import { USERS } from '../seed';

// The consent screen ChatGPT and Claude send a person to (app #350). Access
// goes to the organisation selected in Postra, and the screen did not say
// which: on production the approval landed in an organisation with no channels
// and the assistant answered "you have no channels".

const consentUrl = async () => {
  const anon = await anonymous();
  const redirect = 'http://localhost:6274/oauth/callback';
  const res = await anon.post('/oauth/register', {
    data: { client_name: 'Claude', redirect_uris: [redirect], token_endpoint_auth_method: 'none' },
  });
  expect(res.status(), await res.text()).toBe(201);
  const { client_id } = await res.json();
  await anon.dispose();
  const challenge = createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url');
  const q = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'stack',
  });
  return `/oauth/authorize?${q}`;
};

test('the consent screen names the organisation the access goes to', async ({ page }) => {
  await page.goto(await consentUrl());
  await expect(page.getByRole('button', { name: 'Authorize' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('oauth-organisation')).toContainText(USERS.a.org);
});

test('with more than one organisation, the person picks which one', async ({ page }) => {
  const orgs = [
    { id: 'org-one', name: 'First Org' },
    { id: 'org-two', name: 'Second Org' },
  ];
  await page.route('**/api/user/organizations', (route) => route.fulfill({ json: orgs }));
  const changed: string[] = [];
  await page.route('**/api/user/change-org', async (route) => {
    changed.push(JSON.parse(route.request().postData() || '{}').id);
    await route.fulfill({ json: {} });
  });
  await page.goto(await consentUrl());
  await expect(page.getByRole('button', { name: 'Authorize' })).toBeVisible({ timeout: 20_000 });
  const select = page.getByLabel('Organisation');
  await expect(select.locator('option')).toHaveText(['First Org', 'Second Org']);
  await select.selectOption('org-two');
  await expect.poll(() => changed).toEqual(['org-two']);
});

// A failed switch (network error) left the form disabled for good — no reload,
// Authorize and Deny greyed out.
test('a failed organisation switch leaves the form usable', async ({ page }) => {
  // The person's real organisations (the selected one among them) plus one
  // more to switch to.
  await page.route('**/api/user/organizations', async (route) => {
    const real = await (await route.fetch()).json();
    await route.fulfill({ json: [...real, { id: 'org-two', name: 'Second Org' }] });
  });
  await page.route('**/api/user/change-org', (route) => route.abort('failed'));
  await page.goto(await consentUrl());
  await expect(page.getByRole('button', { name: 'Authorize' })).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('Organisation').selectOption('org-two');
  await expect(page.getByRole('button', { name: 'Authorize' })).toBeEnabled();
  await expect(page.getByLabel('Organisation')).toBeEnabled();
});

// Approving sends the organisation the screen names. When another tab has
// switched the person to a different one, the server refuses (409) and the
// screen says why, instead of leaving Authorize spinning.
test('approval names the organisation shown and a refusal is explained', async ({ page }) => {
  let sent: Record<string, unknown> = {};
  await page.route('**/api/oauth/authorize', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent = JSON.parse(route.request().postData() || '{}');
    await route.fulfill({
      status: 409,
      json: { statusCode: 409, message: 'The selected organization changed, reload the page and try again' },
    });
  });
  await page.goto(await consentUrl());
  await expect(page.getByTestId('oauth-organisation')).toContainText(USERS.a.org, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Authorize' }).click();
  await expect(page.getByText('The selected organization changed, reload the page and try again')).toBeVisible();
  expect(sent.action).toBe('approve');
  expect(typeof sent.organization_id).toBe('string');
});

// Without the organisation on screen there is nothing the person agreed to:
// approving then went to whichever organisation was selected.
test('Authorize waits until the screen names the organisation', async ({ page }) => {
  await page.route('**/api/user/organizations', (route) => route.abort('failed'));
  await page.goto(await consentUrl());
  await expect(page.getByRole('button', { name: 'Deny' })).toBeEnabled({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Authorize' })).toBeDisabled();
  await expect(page.getByTestId('oauth-organisation')).toHaveCount(0);
});
