import { expect, test, type BrowserContext } from '@playwright/test';
import { addMember, database, throwawayOrg } from '../helpers';

// Channel groups without instructions. The menu said "Move / add to customer",
// the dialog had one field where a new name had to be guessed, and the button
// over the calendar appeared only after the first group existed.
test.use({ storageState: { cookies: [], origins: [] } });

type Org = Awaited<ReturnType<typeof throwawayOrg>>;
const signedInto = async (context: BrowserContext, org: Org) =>
  context.addCookies((await org.api.storageState()).cookies);

const groupsOf = async (org: Org) => {
  const { integrations } = await (await org.api.get('/integrations/list')).json();
  return Object.fromEntries(
    integrations.map((i: { id: string; customer?: { name: string } }) => [i.id, i.customer?.name ?? null])
  );
};

test('a group is made from the calendar, then a channel joins and leaves it from its menu', async ({
  page,
  context,
}, info) => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 20, channels: 3 });
  const [first, second, third] = org.channelIds;
  try {
    await signedInto(context, org);
    await page.goto('/launches');

    // Above the calendar, with no group yet.
    await page.getByTestId('channel-groups').click();
    await page.getByRole('button', { name: 'New group' }).click();
    const dialog = page.getByRole('dialog', { name: 'New group' });
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
    await dialog.getByLabel('Group name').fill('Cafe Luna');
    await dialog.getByLabel('Throwaway bluesky 0').check();
    await dialog.getByLabel('Throwaway bluesky 1').check();
    await info.attach('new-group', { body: await page.screenshot(), contentType: 'image/png' });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    expect(await groupsOf(org)).toEqual({ [first]: 'Cafe Luna', [second]: 'Cafe Luna', [third]: null });
    // One group, not one for each channel.
    expect((await (await org.api.get('/integrations/customers')).json()).length).toBe(1);

    // From the channel's menu: one click on the group.
    const row = (name: string) => page.locator('.launches-channel-row', { hasText: name });
    await row('Throwaway bluesky 2').getByRole('button', { name: 'Channel options' }).click();
    await page.getByText('Add to group', { exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Add to group' });
    await info.attach('add-to-group', { body: await page.screenshot(), contentType: 'image/png' });
    await add.getByRole('button', { name: 'Cafe Luna' }).click();
    await expect(add).toBeHidden();
    await expect.poll(async () => (await groupsOf(org))[third]).toBe('Cafe Luna');

    // The same place now says "Change group", and takes the channel out.
    await row('Throwaway bluesky 2').getByRole('button', { name: 'Channel options' }).click();
    await page.getByText('Change group', { exact: true }).click();
    await page.getByRole('dialog', { name: 'Change group' }).getByRole('button', { name: 'Remove from group' }).click();
    await expect.poll(async () => (await groupsOf(org))[third]).toBe(null);

    // The filter names the group it shows.
    await page.getByTestId('channel-groups').click();
    await info.attach('filter', { body: await page.screenshot(), contentType: 'image/png' });
    await page.getByTestId('channel-groups-list').getByText('Cafe Luna').click();
    await expect(page.getByTestId('selected-customer')).toHaveText('Cafe Luna');
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

// The channels are saved one by one: when a later one fails, the ones before
// it are in the group, so "not saved" would be untrue.
test('when a channel fails, the dialog says some were not added and Save finishes the rest', async ({ page, context }) => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 20, channels: 2 });
  const [first, second] = org.channelIds;
  try {
    await signedInto(context, org);
    let fail = true;
    await page.route(`**/integrations/${second}/customer-name`, (route) =>
      fail ? route.fulfill({ status: 500, json: {} }) : route.continue()
    );
    await page.goto('/launches');
    await page.getByTestId('channel-groups').click();
    await page.getByRole('button', { name: 'New group' }).click();
    const dialog = page.getByRole('dialog', { name: 'New group' });
    await dialog.getByLabel('Group name').fill('Cafe Luna');
    await dialog.getByLabel('Throwaway bluesky 0').check();
    await dialog.getByLabel('Throwaway bluesky 1').check();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Some channels were not added to the group.')).toBeVisible();
    await expect(dialog.getByLabel('Throwaway bluesky 0')).not.toBeChecked();
    await expect(dialog.getByLabel('Throwaway bluesky 1')).toBeChecked();
    fail = false;
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    expect(await groupsOf(org)).toEqual({ [first]: 'Cafe Luna', [second]: 'Cafe Luna' });
    expect((await (await org.api.get('/integrations/customers')).json()).length).toBe(1);
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

test('the dialog fits a phone', async ({ page, context }, info) => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 20, channels: 8 });
  try {
    await signedInto(context, org);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/launches');
    await page.getByTestId('channel-groups').click();
    await page.getByRole('button', { name: 'New group' }).click();
    const save = page.getByRole('dialog', { name: 'New group' }).getByRole('button', { name: 'Save' });
    await expect(save).toBeInViewport();
    await info.attach('phone', { body: await page.screenshot(), contentType: 'image/png' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

test('a member who cannot change channels is not offered a new group', async ({ page, context }) => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 20, channels: 3 });
  const member = await addMember(prisma, org.orgId, 'USER');
  try {
    await context.addCookies((await member.api.storageState()).cookies);
    await page.goto('/launches');
    await expect(page.getByText('Throwaway bluesky 0').first()).toBeVisible();
    await expect(page.getByTestId('channel-groups')).toHaveCount(0);
  } finally {
    await member.remove();
    await org.remove();
    await prisma.$disconnect();
  }
});
