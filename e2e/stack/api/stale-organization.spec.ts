import { expect, test } from '@playwright/test';
import { addMember, database, throwawayOrg } from '../helpers';

// Upstream cb40ba13a: a person removed from the organization picked in their
// browser kept working in another of their organizations, while the page
// still showed the old one, so a post or a channel could land in the wrong
// place. The browser sends the `showorg` cookie on its own; the request is
// refused once with a reload, the cookie is cleared, and the next request is
// served from the person's remaining organization, with no reload loop.

const prisma = database();

test.afterAll(async () => {
  await prisma.$disconnect();
});

test('removed from the selected organization: one refusal, then the remaining one', async () => {
  const home = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
  const other = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
  const member = await addMember(prisma, home.orgId, 'USER');
  try {
    await prisma.userOrganization.create({
      data: { userId: member.userId, organizationId: other.orgId, role: 'USER' },
    });

    // The browser picks the other organization: /user/change-org sets the cookie.
    const picked = await member.api.post('/user/change-org', { data: { id: other.orgId } });
    expect(picked.status()).toBe(200);
    const self = await member.api.get('/user/self');
    expect(self.status()).toBe(200);
    expect((await self.json()).orgId).toBe(other.orgId);

    // Its owner removes them.
    const removed = await other.api.delete(`/settings/team/${member.userId}`);
    expect(removed.status()).toBeLessThan(300);

    // The next request is refused, not served from the home organization.
    const refused = await member.api.get('/user/self');
    expect(refused.status()).toBe(403);
    expect(refused.headers()['reload']).toBe('true');
    expect(refused.headers()['logout']).toBeUndefined();
    const cleared = refused
      .headersArray()
      .filter((h) => h.name.toLowerCase() === 'set-cookie')
      .map((h) => h.value);
    expect(cleared.some((c) => /^showorg=;/.test(c))).toBe(true);
    expect(cleared.some((c) => /^auth=/.test(c))).toBe(false);

    // After the reload: still signed in, in the organization that is left.
    const after = await member.api.get('/user/self');
    expect(after.status()).toBe(200);
    expect((await after.json()).orgId).toBe(home.orgId);
    const again = await member.api.get('/user/self');
    expect(again.status()).toBe(200);
  } finally {
    await member.remove();
    await other.remove();
    await home.remove();
  }
});

test('a stale cookie does not stop picking another organization', async () => {
  const home = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
  const other = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
  const member = await addMember(prisma, home.orgId, 'USER');
  try {
    await prisma.userOrganization.create({
      data: { userId: member.userId, organizationId: other.orgId, role: 'USER' },
    });
    expect((await member.api.post('/user/change-org', { data: { id: other.orgId } })).status()).toBe(200);
    expect((await other.api.delete(`/settings/team/${member.userId}`)).status()).toBeLessThan(300);

    // The organization switcher, with the cookie still naming the old one.
    const picked = await member.api.post('/user/change-org', { data: { id: home.orgId } });
    expect(picked.status()).toBe(200);
    const self = await member.api.get('/user/self');
    expect(self.status()).toBe(200);
    expect((await self.json()).orgId).toBe(home.orgId);
  } finally {
    await member.remove();
    await other.remove();
    await home.remove();
  }
});
