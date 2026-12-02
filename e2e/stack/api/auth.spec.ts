import { expect, request, test } from '@playwright/test';
import { hashSync } from 'bcrypt';
import { sign } from 'jsonwebtoken';
import { BACKEND_URL, anonymous, database, signedIn, throwawayOrg } from '../helpers';
import { USERS } from '../seed';

test.describe('auth', () => {
  test('wrong password is refused without a session cookie', async () => {
    const api = await anonymous();
    const res = await api.post('/auth/login', {
      data: { email: USERS.a.email, password: 'wrong-password', provider: 'LOCAL' },
    });
    expect(res.status()).toBe(400);
    expect(res.headers()['set-cookie'] ?? '').not.toContain('auth=ey');
    await api.dispose();
  });

  test('unknown e-mail answers like a wrong password', async () => {
    const api = await anonymous();
    const res = await api.post('/auth/login', {
      data: { email: 'nobody@example.com', password: 'whatever-1', provider: 'LOCAL' },
    });
    expect(res.status()).toBe(400);
    await api.dispose();
  });

  test('protected routes refuse a request without a session', async () => {
    const api = await anonymous();
    for (const path of ['/posts/tags', '/integrations/list', '/user/self']) {
      const res = await api.get(path);
      expect(res.status(), path).toBe(401);
    }
    await api.dispose();
  });

  test('a signed-in user sees their own organisation only', async () => {
    const api = await signedIn('a');
    const res = await api.get('/user/organizations');
    expect(res.status()).toBe(200);
    const orgs: { name: string }[] = await res.json();
    expect(orgs.map((o) => o.name)).toEqual([USERS.a.org]);
    await api.dispose();
  });
});

// 2.2.11: the state of a sign-in with Google works once. The first use gets
// past the state check (and fails later, at Google, on a made-up code); the
// second, and a made-up state, stop at the state.
test('a Google sign-in state works once', async () => {
  const api = await anonymous();
  const link = await (await api.get('/auth/oauth/GOOGLE')).text();
  const state = new URL(link.replace(/^"|"$/g, '')).searchParams.get('state');
  expect(state).toMatch(/^auth-/);
  const exists = (s: string) => api.post('/auth/oauth/GOOGLE/exists', { data: { code: 'made-up', state: s } });

  const first = await exists(state!);
  expect(first.status()).toBe(400);
  expect(await first.text()).toContain('Sign-in with this provider failed');
  for (const s of [state!, 'auth-made-up']) {
    const res = await exists(s);
    // Was a 500 for both.
    expect(res.status(), s).toBe(400);
    expect(await res.text()).toBe('Invalid or expired state');
  }
  await api.dispose();
});

// Domain=.postra.co.uk sent every cookie, the session token included, to
// every subdomain - the status page on GitHub Pages among them. The sign-in
// state cookie is written with the session cookie's scope.
test('cookies are host-only', async () => {
  const api = await anonymous();
  const res = await api.get('/auth/oauth/GOOGLE');
  expect(res.status()).toBe(200);
  const cookie = res
    .headersArray()
    .filter((h) => h.name.toLowerCase() === 'set-cookie')
    .map((h) => h.value)
    .find((v) => v.startsWith('postra_oauth='));
  expect(cookie).toBeDefined();
  expect(cookie).not.toMatch(/domain=/i);
  await api.dispose();
});

test('a link from a mail (password reset, activation) is not a session', async () => {
  // The reset link carried the same id and tokenVersion a session does, under
  // the default 30-day JWT expiry: a leaked, unused link signed its holder in
  // for a month. The activation link was the session token itself.
  const prisma = database();
  try {
    const user = await prisma.user.findFirstOrThrow({ where: { email: USERS.a.email } });
    const secret = process.env.JWT_SECRET!;
    const links = {
      'reset link as minted until now': sign(
        { id: user.id, tokenVersion: user.tokenVersion, expires: '2099-01-01 00:00:00' },
        secret,
        { expiresIn: '30d' }
      ),
      'reset link': sign(
        { id: user.id, tokenVersion: user.tokenVersion, expires: '2099-01-01 00:00:00', purpose: 'reset' },
        secret,
        { expiresIn: '20m' }
      ),
      'activation link': sign(
        { id: user.id, email: user.email, activated: false, purpose: 'activate' },
        secret,
        { expiresIn: '30d' }
      ),
    };
    for (const [what, token] of Object.entries(links)) {
      const asLink = await request.newContext({ baseURL: BACKEND_URL, extraHTTPHeaders: { auth: token } });
      expect((await asLink.get('/user/self')).status(), what).not.toBe(200);
      await asLink.dispose();
    }

    // A real session for the same user still works.
    const session = sign({ id: user.id, email: user.email, tokenVersion: user.tokenVersion }, secret, {
      expiresIn: '30d',
    });
    const asUser = await request.newContext({ baseURL: BACKEND_URL, extraHTTPHeaders: { auth: session } });
    expect((await asUser.get('/user/self')).status()).toBe(200);
    await asUser.dispose();
  } finally {
    await prisma.$disconnect();
  }
});

test('a wallet sign-in with a bad signature gets no account', async () => {
  // An unverifiable wallet token came back as { id: '', email: '' }, which
  // passed as a user: the first one created an account with an empty
  // identity and every later bad signature signed into it.
  const prisma = database();
  try {
    const garbage = (n: number) =>
      Buffer.from(JSON.stringify({ publicKey: `x${n}`, challenge: 'y', signature: 'zz' })).toString('base64');
    const attempts = [
      ['/auth/register', { provider: 'WALLET', providerToken: garbage(1), company: 'Stack wallet', termsAccepted: true }],
      ['/auth/register', { provider: 'WALLET', providerToken: garbage(2), company: 'Stack wallet', termsAccepted: true }],
    ] as const;
    for (const [path, data] of attempts) {
      const api = await anonymous();
      const res = await api.post(path, { data });
      expect(res.status(), `${path}: ${await res.text()}`).toBeGreaterThanOrEqual(400);
      expect(res.status()).toBeLessThan(500);
      await api.dispose();
    }
    expect(await prisma.user.count({ where: { providerName: 'WALLET', providerId: '' } })).toBe(0);
  } finally {
    await prisma.$disconnect();
  }
});

test("someone else's activation link does not replace the session in this browser", async () => {
  // The activation page posts on open and the answer set the auth cookie, so
  // opening another account's link signed the browser into that account.
  const prisma = database();
  const signedInA = await signedIn('a');
  const pending = await prisma.user.create({
    data: {
      email: `pending-${Date.now()}@example.com`,
      password: 'x',
      providerName: 'LOCAL',
      name: 'Pending',
      lastName: 'User',
      timezone: 0,
      activated: false,
    },
  });
  try {
    const code = sign({ id: pending.id, email: pending.email, activated: false, purpose: 'activate' }, process.env.JWT_SECRET!);
    const res = await signedInA.post('/auth/activate', { data: { code } });
    expect(res.status()).toBe(200);
    // This browser did not make the sign-up: nothing is activated yet, the
    // page asks for the sign-up password. No session, this browser stays A.
    const body = await res.json();
    expect(body).toEqual({ can: true, signIn: true, email: pending.email });
    expect(res.headers()['set-cookie'] ?? '').not.toMatch(/(^|[ ,])auth=[^;]/);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: pending.id } })).activated).toBe(false);
    expect((await (await signedInA.get('/user/self')).json()).email).toBe(USERS.a.email);
  } finally {
    await prisma.user.deleteMany({ where: { id: pending.id } });
    await signedInA.dispose();
    await prisma.$disconnect();
  }
});

test('the activation link in another browser: the sign-up password activates and signs in, a new one replaces it', async () => {
  const prisma = database();
  const make = (tag: string) =>
    prisma.user.create({
      data: {
        email: `activate-${tag}-${Date.now()}@example.com`,
        password: hashSync('Sign-up-pass-1', 10),
        providerName: 'LOCAL',
        name: 'Pending',
        lastName: 'User',
        timezone: 0,
        activated: false,
      },
    });
  const owner = await make('owner');
  const stranger = await make('stranger');
  const codeOf = (u: { id: string; email: string }) =>
    sign({ id: u.id, email: u.email, activated: false, purpose: 'activate' }, process.env.JWT_SECRET!);
  const browser = await anonymous();
  try {
    // The password alone is not enough, and a wrong one activates nothing.
    const wrong = await browser.post('/auth/activate/sign-in', { data: { code: codeOf(owner), password: 'Guess-pass-1' } });
    expect(wrong.status()).toBe(400);
    expect(wrong.headers()['set-cookie'] ?? '').not.toMatch(/(^|[\s,])auth=[^;]/);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).activated).toBe(false);
    const noLink = await browser.post('/auth/activate/sign-in', { data: { code: 'not-a-link', password: 'Sign-up-pass-1' } });
    expect(noLink.status()).toBe(400);

    // The link with the sign-up password: active and signed in, password kept.
    const right = await browser.post('/auth/activate/sign-in', { data: { code: codeOf(owner), password: 'Sign-up-pass-1' } });
    expect(right.status(), await right.text()).toBe(200);
    expect(right.headers()['set-cookie'] ?? '').toMatch(/(^|[\s,])auth=[^;]/);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).activated).toBe(true);
    const again = await anonymous();
    const login = await again.post('/auth/login', { data: { provider: 'LOCAL', email: owner.email, password: 'Sign-up-pass-1' } });
    expect(login.status()).toBe(200);
    await again.dispose();

    // The owner of an address a stranger signed up with chooses a new
    // password through the link: the stranger's one stops working.
    const holder = await anonymous();
    const reset = await holder.post('/auth/activate/reset', { data: { code: codeOf(stranger) } });
    expect(reset.status()).toBe(200);
    expect(typeof (await reset.json()).setPassword).toBe('string');
    expect(reset.headers()['set-cookie'] ?? '').not.toMatch(/(^|[\s,])auth=[^;]/);
    const late = await holder.post('/auth/activate/sign-in', { data: { code: codeOf(stranger), password: 'Sign-up-pass-1' } });
    expect(await late.json()).toEqual({ can: false });
    const strangerLogin = await holder.post('/auth/login', { data: { provider: 'LOCAL', email: stranger.email, password: 'Sign-up-pass-1' } });
    expect(strangerLogin.status()).toBe(400);
    await holder.dispose();
  } finally {
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, stranger.id] } } });
    await browser.dispose();
    await prisma.$disconnect();
  }
});

// The state was good in any browser. Someone could start a sign-in
// with their own Google account, stop at the callback and send the link on:
// the victim's browser finished it and landed in the sender's account (or
// registered one the sender can sign in to). The state now only works in the
// browser that asked for it.
test('a Google sign-in state does not work in another browser', async () => {
  const attacker = await anonymous();
  const link = await (await attacker.get('/auth/oauth/GOOGLE')).text();
  const state = new URL(link.replace(/^"|"$/g, '')).searchParams.get('state');

  const victim = await anonymous();
  const res = await victim.post('/auth/oauth/GOOGLE/exists', { data: { code: 'made-up', state } });
  // Was "Sign-in with this provider failed": past the state, on to Google.
  expect(res.status()).toBe(400);
  expect(await res.text()).toBe('Invalid or expired state');
  await Promise.all([attacker.dispose(), victim.dispose()]);
});

// Two requests with the same reset link both passed the single-use check before
// either wrote, and the later password won.
test('a password reset link works once, even for two requests at the same moment', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 3, channels: 0 });
  try {
    const { userId } = await prisma.userOrganization.findFirstOrThrow({ where: { organizationId: org.orgId } });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const link = sign(
      { id: user.id, tokenVersion: user.tokenVersion, expires: '2099-01-01 00:00:00', purpose: 'reset' },
      process.env.JWT_SECRET!,
      { expiresIn: '20m' }
    );
    const api = await anonymous();
    const results = await Promise.all(
      ['Owner-chose-this-9!x', 'Someone-else-chose-7!q'].map(async (password) =>
        (await api.post('/auth/forgot-return', { data: { token: link, password, repeatPassword: password } })).json()
      )
    );
    expect(results.filter((r) => r.reset === true)).toHaveLength(1);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).tokenVersion).toBe(user.tokenVersion + 1);
    await api.dispose();
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

// An account made with Google has no password. "Set a password" in Settings
// mails the same kind of link; redeeming it answered "expired" because the
// write only took accounts made with a password.
test('an account made with Google sets its first password with the link and signs in with it', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 3, channels: 0 });
  try {
    const { userId } = await prisma.userOrganization.findFirstOrThrow({ where: { organizationId: org.orgId } });
    const user = await prisma.user.update({
      where: { id: userId },
      data: { password: null, providerName: 'GOOGLE', providerId: `stack-google-${userId}` },
    });
    await prisma.userIdentity.create({
      data: { userId, provider: 'GOOGLE', sub: `stack-google-${userId}`, email: user.email },
    });
    const link = sign(
      { id: user.id, tokenVersion: user.tokenVersion, expires: '2099-01-01 00:00:00', purpose: 'reset' },
      process.env.JWT_SECRET!,
      { expiresIn: '20m' }
    );
    const password = 'First-password-4!z';
    const api = await anonymous();
    const set = await api.post('/auth/forgot-return', { data: { token: link, password, repeatPassword: password } });
    expect((await set.json()).reset).toBe(true);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(after.password).not.toBeNull();
    expect(after.providerName).toBe('GOOGLE');

    const login = await api.post('/auth/login', { data: { email: user.email, password, provider: 'LOCAL' } });
    expect(login.status()).toBe(200);
    // Google stays a way in.
    expect(await prisma.userIdentity.count({ where: { userId, provider: 'GOOGLE' } })).toBe(1);
    await api.dispose();
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});

// The session token (the `auth` cookie, or the app's token) has
// the current tokenVersion and no `expires`, and the reset took it: a stolen
// session set a new password without the old one.
test('a session token does not reset the password', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 3, channels: 0 });
  try {
    const { userId } = await prisma.userOrganization.findFirstOrThrow({ where: { organizationId: org.orgId } });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const session = sign({ id: user.id, email: user.email, tokenVersion: user.tokenVersion }, process.env.JWT_SECRET!, { expiresIn: '30d' });
    const api = await anonymous();
    const password = 'Taken-over-account-1!';
    const res = await api.post('/auth/forgot-return', { data: { token: session, password, repeatPassword: password } });
    expect(await res.json()).toMatchObject({ reset: false });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).tokenVersion).toBe(user.tokenVersion);
    await api.dispose();
  } finally {
    await org.remove();
    await prisma.$disconnect();
  }
});
