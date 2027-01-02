import { expect, request, test } from '@playwright/test';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';

// The language is a setting of the account: picked once, it is there in the
// next browser the person signs in on, and their mails are written in it.
test('a picked language is saved and opens the next browser in it', async () => {
  const prisma = database();
  const owner = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 0 });
  try {
    const before = await prisma.user.findFirstOrThrow({
      where: { organizations: { some: { organizationId: owner.orgId } } },
    });
    expect(before.language).toBeNull();

    const refused = await owner.api.post('/user/language', { data: { language: 'de' } });
    expect(refused.status()).toBe(400);
    const saved = await owner.api.post('/user/language', { data: { language: 'pl' } });
    expect(saved.status(), await saved.text()).toBe(201);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: before.id } });
    expect(after.language).toBe('pl');

    const signIn = async (cookie?: string) => {
      const browser = await request.newContext({
        baseURL: BACKEND_URL,
        extraHTTPHeaders: {
          'x-forwarded-for': cookie ? '198.19.7.1' : '198.19.7.2',
          ...(cookie ? { cookie } : {}),
        },
      });
      const res = await browser.post('/auth/login', {
        data: { email: owner.email, password: owner.password, provider: 'LOCAL' },
      });
      expect(res.status(), await res.text()).toBe(200);
      const set = res.headersArray().filter((h) => h.name.toLowerCase() === 'set-cookie');
      await browser.dispose();
      return set.map((h) => h.value).find((v) => v.startsWith('i18next='));
    };
    expect(await signIn()).toMatch(/^i18next=pl;.*Max-Age=31536000/i);
    // Somebody picked English on this browser: it stays.
    expect(await signIn('i18next=en')).toBeUndefined();
  } finally {
    await owner.remove();
    await prisma.$disconnect();
  }
});
