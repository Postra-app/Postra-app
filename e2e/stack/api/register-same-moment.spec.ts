import { expect, request as pwRequest, test } from '@playwright/test';
import { BACKEND_URL, database } from '../helpers';

// Two sign-ups with one address at the same moment both pass the "is it
// taken" check, and the database refuses the second. Its own error, with file
// paths and code, was sent to the sign-up form.
test('two sign-ups with one address at once: one account, and a plain answer for the other', async () => {
  const prisma = database();
  const stamp = `${process.pid}-${Date.now()}`;
  const emails = [0, 1, 2, 3].map((i) => `same-moment-${stamp}-${i}@example.com`);
  try {
    for (const email of emails) {
      const api = await pwRequest.newContext({
        baseURL: BACKEND_URL,
        extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
      });
      const signUp = () =>
        api.post('/auth/register', {
          data: {
            provider: 'LOCAL',
            email,
            password: 'Stack-moment-T-1',
            company: 'Stack moment',
            termsAccepted: true,
          },
        });
      const answers = await Promise.all([signUp(), signUp(), signUp()]);
      const refused = answers.filter((a) => !a.ok());
      expect(refused).toHaveLength(2);
      for (const answer of refused) {
        expect(answer.status()).toBe(400);
        expect(await answer.text()).toBe('Email already exists');
      }
      await api.dispose();
    }
  } finally {
    const users = await prisma.user.findMany({
      where: { email: { in: emails } },
      include: { organizations: true },
    });
    await prisma.organization.deleteMany({
      where: { id: { in: users.flatMap((u) => u.organizations.map((o) => o.organizationId)) } },
    });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await prisma.$disconnect();
  }
});
