import { expect, request as pwRequest, test } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { BACKEND_URL, anonymous, database, makeAdministrator, throwawayOrg } from '../helpers';

// An offer link for one company: whoever signs up through it before its last
// day gets a plan free for some months, without a card. Before it a free
// plan could only be promised to an address we already knew, and a mail to a
// company could offer nothing but the usual trial. The stack sends no mail,
// so its accounts are active at sign-up and get the plan then; with an email
// provider the plan waits for the activation link (auth.signup-offer.spec.ts).
let prisma: PrismaClient;
test.beforeAll(() => {
  prisma = database();
});
test.afterAll(async () => {
  await prisma.$disconnect();
});

const signUp = async (email: string, signupOffer?: string) => {
  // Sign-ups are limited per address; every run comes from its own.
  const api = await pwRequest.newContext({
    baseURL: BACKEND_URL,
    extraHTTPHeaders: {
      'x-forwarded-for': `198.19.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`,
    },
  });
  try {
    const res = await api.post('/auth/register', {
      data: {
        provider: 'LOCAL',
        email,
        password: 'Stack-offer-T-1',
        company: 'Stack agency',
        termsAccepted: true,
        ...(signupOffer ? { signupOffer } : {}),
      },
    });
    // Read before the context goes: a disposed response has no body.
    return { status: res.status(), text: await res.text() };
  } finally {
    await api.dispose();
  }
};

const removeUser = async (email: string) => {
  const user = await prisma.user.findFirst({ where: { email } });
  if (!user) return;
  const orgs = await prisma.userOrganization.findMany({ where: { userId: user.id } });
  await prisma.organization.deleteMany({ where: { id: { in: orgs.map((o) => o.organizationId) } } });
  await prisma.user.deleteMany({ where: { id: user.id } });
};

const orgOf = async (email: string) =>
  (
    await prisma.userOrganization.findFirstOrThrow({
      where: { user: { email } },
      include: { organization: { include: { subscription: true } } },
    })
  ).organization;

const administrator = async () => {
  const staff = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 3, channels: 0 });
  const staffUser = await prisma.userOrganization.findFirstOrThrow({ where: { organizationId: staff.orgId } });
  await makeAdministrator(prisma, { api: staff.api, userId: staffUser.userId });
  await expect.poll(async () => (await staff.api.get('/admin/stats')).status(), { timeout: 60_000 }).toBe(200);
  return { ...staff, userId: staffUser.userId };
};

const describe = async (code: string) => {
  const anon = await anonymous();
  try {
    const res = await anon.get(`/auth/offer/${code}`);
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()).offer;
  } finally {
    await anon.dispose();
  }
};

test('a sign-up through an offer link gets the plan for its months, and the link works once', async () => {
  test.setTimeout(180_000);
  const staff = await administrator();
  const stamp = `${process.pid}-${Date.now()}`;
  const first = `agency-${stamp}@example.com`;
  const second = `agency-two-${stamp}@example.com`;
  let offerId = '';
  try {
    const made = await staff.api.post('/admin/signup-offers', {
      data: { subscription: 'ULTIMATE', months: 3, days: 7, note: 'Stack Agency Ltd' },
    });
    expect(made.status(), await made.text()).toBe(201);
    const offer = await made.json();
    offerId = offer.id;
    expect(offer).toMatchObject({ tier: 'ULTIMATE', months: 3, note: 'Stack Agency Ltd', consumedAt: null });
    expect(offer.code).toMatch(/^[a-z0-9]{24}$/);

    // The sign-up page asks what the link gives, without a session.
    const shown = await describe(offer.code);
    expect(shown).toMatchObject({ plan: 'Business', months: 3 });
    expect(new Date(shown.expiresAt).toISOString()).toBe(new Date(offer.expiresAt).toISOString());

    const before = Date.now();
    const registered = await signUp(first, offer.code);
    expect(registered.status, registered.text).toBeLessThan(300);

    const org = await orgOf(first);
    expect(org.signupOffer).toBe(offer.code);
    // No trial is waiting behind the plan: when the months end the
    // organisation picks a plan.
    expect(org.allowTrial).toBe(false);
    expect(org.subscription).toMatchObject({
      subscriptionTier: 'ULTIMATE',
      isLifetime: false,
      compReason: 'offer',
      deletedAt: null,
    });
    const days = (org.subscription!.compEndsAt!.getTime() - before) / 86_400_000;
    expect(days).toBeGreaterThan(88);
    expect(days).toBeLessThan(93);

    const used = await prisma.signupOffer.findUniqueOrThrow({ where: { id: offer.id } });
    expect(used.consumedAt).not.toBeNull();
    expect(used.organizationId).toBe(org.id);

    // Used: the page is told there is no offer, and a second account through
    // the same link is an ordinary new account.
    expect(await describe(offer.code)).toBeNull();
    const again = await signUp(second, offer.code);
    expect(again.status, again.text).toBeLessThan(300);
    expect((await orgOf(second)).subscription).toBeNull();

    // The admin list shows the link as used, by whom, and the comp in force.
    const list = await (await staff.api.get('/admin/comps')).json();
    expect(list.offers.find((o: any) => o.id === offer.id)).toMatchObject({
      organization: { name: 'Stack agency' },
    });
    expect(list.comps.find((c: any) => c.organizationId === org.id)).toMatchObject({
      subscriptionTier: 'ULTIMATE',
      compReason: 'offer',
    });

    // A used link is history: it cannot be deleted.
    expect((await staff.api.delete(`/admin/signup-offers/${offer.id}`)).status()).toBe(404);
  } finally {
    await removeUser(first);
    await removeUser(second);
    if (offerId) await prisma.signupOffer.deleteMany({ where: { id: offerId } });
    await staff.remove();
  }
});

// The link is claimed in the same transaction as the plan is written: two
// sign-ups arriving together cannot both get it, and the one that does not
// is an ordinary account.
test('two sign-ups through one link at the same moment: one plan, one ordinary account', async () => {
  test.setTimeout(180_000);
  const staff = await administrator();
  const stamp = `${process.pid}-${Date.now()}`;
  const emails = [0, 1, 2, 3].map((n) => `race-${n}-${stamp}@example.com`);
  let offerId = '';
  try {
    const made = await staff.api.post('/admin/signup-offers', {
      data: { subscription: 'PRO', months: 1, days: 7 },
    });
    expect(made.status(), await made.text()).toBe(201);
    const offer = await made.json();
    offerId = offer.id;

    const results = await Promise.all(emails.map((email) => signUp(email, offer.code)));
    for (const result of results) expect(result.status, result.text).toBeLessThan(300);

    const orgs = await Promise.all(emails.map((email) => orgOf(email)));
    const withPlan = orgs.filter((org) => org.subscription);
    expect(withPlan).toHaveLength(1);
    expect(withPlan[0].subscription).toMatchObject({ subscriptionTier: 'PRO', compReason: 'offer' });
    const used = await prisma.signupOffer.findUniqueOrThrow({ where: { id: offer.id } });
    expect(used.organizationId).toBe(withPlan[0].id);
    // The others keep the trial offer of any new account.
    for (const org of orgs.filter((o) => !o.subscription)) expect(org.allowTrial).toBe(true);
  } finally {
    for (const email of emails) await removeUser(email);
    if (offerId) await prisma.signupOffer.deleteMany({ where: { id: offerId } });
    await staff.remove();
  }
});

test('a link past its last day, a deleted link and an unknown code give an ordinary account', async () => {
  test.setTimeout(180_000);
  const staff = await administrator();
  const stamp = `${process.pid}-${Date.now()}`;
  const late = `late-${stamp}@example.com`;
  const gone = `gone-${stamp}@example.com`;
  const unknown = `unknown-${stamp}@example.com`;
  const ids: string[] = [];
  try {
    const make = async () => {
      const res = await staff.api.post('/admin/signup-offers', {
        data: { subscription: 'PRO', months: 1, days: 2 },
      });
      expect(res.status(), await res.text()).toBe(201);
      const offer = await res.json();
      ids.push(offer.id);
      return offer;
    };

    const expired = await make();
    await prisma.signupOffer.update({
      where: { id: expired.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    expect(await describe(expired.code)).toBeNull();
    expect((await signUp(late, expired.code)).status).toBeLessThan(300);
    expect((await orgOf(late)).subscription).toBeNull();
    expect((await prisma.signupOffer.findUniqueOrThrow({ where: { id: expired.id } })).consumedAt).toBeNull();

    const deleted = await make();
    expect((await staff.api.delete(`/admin/signup-offers/${deleted.id}`)).status()).toBe(200);
    expect(await prisma.signupOffer.findUnique({ where: { id: deleted.id } })).toBeNull();
    expect(await describe(deleted.code)).toBeNull();
    expect((await signUp(gone, deleted.code)).status).toBeLessThan(300);
    expect((await orgOf(gone)).subscription).toBeNull();

    // Anything in ?offer= that is not a code is dropped and never stops the
    // sign-up.
    expect(await describe('ffffffffffffffffffffffff')).toBeNull();
    const odd = await signUp(unknown, 'https://example.com/?a=1');
    expect(odd.status, odd.text).toBeLessThan(300);
    const org = await orgOf(unknown);
    expect(org.signupOffer).toBeNull();
    expect(org.subscription).toBeNull();
  } finally {
    await removeUser(late);
    await removeUser(gone);
    await removeUser(unknown);
    await prisma.signupOffer.deleteMany({ where: { id: { in: ids } } });
    await staff.remove();
  }
});

test('bad offers are refused with 400 and nothing is stored', async () => {
  test.setTimeout(120_000);
  const staff = await administrator();
  try {
    for (const data of [
      { subscription: 'FREE', months: 3, days: 7 },
      { subscription: 'PRO', months: null, days: 7 },
      { subscription: 'PRO', months: 2, days: 7 },
      { subscription: 'PRO', months: 3 },
      { subscription: 'PRO', months: 3, days: 365 },
      { subscription: 'PRO', months: '3', days: '7' },
    ]) {
      const res = await staff.api.post('/admin/signup-offers', { data });
      expect(res.status(), JSON.stringify(data)).toBe(400);
    }
    // Only this administrator's: the tests beside this one make offers of their own.
    expect(await prisma.signupOffer.count({ where: { createdById: staff.userId } })).toBe(0);
  } finally {
    await staff.remove();
  }
});
