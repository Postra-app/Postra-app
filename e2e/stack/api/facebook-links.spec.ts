import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// Facebook may limit a Page to 8 posts with a link a month. The composer asks
// how many the Page already has before the date of the post being written.
test('counts the posts with a link of this Page, this month, before this date', async () => {
  const prisma = database();
  const mine = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 2, provider: 'facebook' });
  const other = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  try {
    const [page, second] = await prisma.integration.findMany({ where: { organizationId: mine.orgId }, orderBy: { name: 'asc' } });
    const add = (publishDate: string, more: object = {}) =>
      prisma.post.create({
        data: {
          state: 'PUBLISHED',
          organizationId: mine.orgId,
          integrationId: page.id,
          group: `fb-links-${Math.random()}`,
          content: '<p>Our sale: https://example.com/sale</p>',
          publishDate: new Date(publishDate),
          ...more,
        },
      });
    await add('2031-05-01T00:00:00Z');
    const edited = await add('2031-05-02T10:00:00Z', { state: 'QUEUE' });
    const plain = await add('2031-05-03T10:00:00Z', { content: '<p>No link, a comment has it</p>' });
    await add('2031-05-03T10:00:00Z', { parentPostId: plain.id });
    // Deleted in Postra after it went out: still on the Page.
    await add('2031-05-04T09:00:00Z', { deletedAt: new Date() });
    // None of these count.
    await add('2031-04-30T23:59:00Z');
    await add('2031-05-20T10:00:00Z');
    await add('2031-05-04T10:00:00Z', { state: 'DRAFT' });
    await add('2031-05-04T10:00:00Z', { state: 'ERROR' });
    await add('2031-05-04T10:00:00Z', { state: 'QUEUE', deletedAt: new Date() });
    await add('2031-05-04T10:00:00Z', { integrationId: second.id });
    await add('2031-05-04T10:00:00Z', { content: '<p>Write to us: https://wa.me/441234567890</p>' });

    const count = async (who: typeof mine, query: Record<string, string>) => {
      const res = await who.api.get(`/posts/facebook-links?${new URLSearchParams(query)}`);
      expect(res.status(), await res.text()).toBe(200);
      return res.json();
    };
    const at = { integration: page.id, date: '2031-05-10T09:00:00.000Z' };
    expect(await count(mine, at)).toEqual({ count: 4 });
    expect(await count(mine, { ...at, group: edited.group })).toEqual({ count: 3 });
    // Someone else's Page, and a date that is none.
    expect(await count(other, at)).toEqual({ count: 0 });
    expect(await count(mine, { ...at, date: 'x' })).toEqual({ count: 0 });
  } finally {
    await mine.remove();
    await other.remove();
    await prisma.$disconnect();
  }
});
