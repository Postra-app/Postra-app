import { randomInt } from 'crypto';
import { expect, request, test } from '@playwright/test';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';

// Guessing a password through the sign-in form, against the real backend and
// Redis: signing in with the right password never counts, an address gets thirty
// failures in fifteen minutes, and an account takes ten wrong passwords from
// anywhere before it stops accepting even the right one for fifteen minutes. Locally the backend reads the client address from
// the last X-Forwarded-For entry, as it does behind the load balancer, so a
// different header stands for a different machine.
const from = (ip: string) =>
  request.newContext({ baseURL: BACKEND_URL, extraHTTPHeaders: { 'x-forwarded-for': ip } });

// An address nobody else signs in from. The stack's seed uses the first
// addresses of 198.51.100.0/24, and one of those arrives here with a try
// already spent, so the fifth wrong password answered 429; an address picked
// from the clock repeats when the test runs twice within fifteen minutes.
const ownAddress = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

const signIn = (api: Awaited<ReturnType<typeof from>>, email: string, password: string) =>
  api.post('/auth/login', { data: { provider: 'LOCAL', email, password } });

test('the right password is never refused for how often people sign in from one address', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 3, channels: 0 });
  const address = ownAddress();
  const web = await from(address);
  const phone = await request.newContext({
    baseURL: BACKEND_URL,
    extraHTTPHeaders: { 'x-forwarded-for': address, 'x-client': 'mobile' },
  });
  try {
    for (let i = 0; i < 8; i++) {
      // A slip now and then, as people do, on the web and in the phone app.
      if (i % 4 === 0) expect((await signIn(web, org.email, `typo-${i}-Aa1`)).status()).toBe(400);
      expect((await signIn(web, org.email, org.password)).status()).toBe(200);
      expect((await signIn(phone, org.email, org.password)).status()).toBe(200);
    }
  } finally {
    await web.dispose();
    await phone.dispose();
    await org.remove();
    await prisma.$disconnect();
  }
});

test('an address that fails thirty times, on any accounts, is refused and told when to come back', async () => {
  const api = await from(ownAddress());
  try {
    const statuses: number[] = [];
    for (let i = 0; i < 30; i++) {
      statuses.push((await signIn(api, `nobody-${i}-${randomInt(1e9)}@example.com`, 'guess-Aa1')).status());
    }
    expect(new Set(statuses)).toEqual(new Set([400]));
    await expect
      .poll(async () => (await signIn(api, `nobody-${randomInt(1e9)}@example.com`, 'guess-Aa1')).status())
      .toBe(429);
    const refused = await signIn(api, 'nobody@example.com', 'guess-Aa1');
    expect(Number(refused.headers()['retry-after'])).toBeGreaterThan(0);
    expect(Number(refused.headers()['retry-after'])).toBeLessThanOrEqual(900);
  } finally {
    await api.dispose();
  }
});

test('an account takes ten wrong passwords from any number of addresses, then refuses even the right one', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 3, channels: 0 });
  const contexts: Awaited<ReturnType<typeof from>>[] = [];
  try {
    // Ten wrong passwords, two from each of five addresses: no address
    // reaches its own limit.
    for (let i = 0; i < 10; i++) {
      if (i % 2 === 0) contexts.push(await from(ownAddress()));
      const res = await signIn(contexts[contexts.length - 1], org.email, `guess-${i}-Aa1`);
      expect(res.status(), await res.text()).toBe(400);
    }
    const fresh = await from(ownAddress());
    contexts.push(fresh);
    const right = await signIn(fresh, org.email, org.password);
    expect(right.status()).toBe(400);
    expect(await right.text()).toBe('Too many failed login attempts. Please try again in a few minutes.');
    expect(right.headers()['set-cookie'] ?? '').not.toContain('auth=ey');
  } finally {
    for (const c of contexts) await c.dispose();
    await org.remove();
    await prisma.$disconnect();
  }
});
