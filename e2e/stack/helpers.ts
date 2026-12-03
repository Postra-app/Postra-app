import { APIRequestContext, expect, request as pwRequest } from '@playwright/test';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { hashSync } from 'bcrypt';
import { UserKey, USERS } from './seed';
import { totpCode, totpStep } from '../../libraries/helpers/src/auth/totp';

export const BACKEND_URL = 'http://localhost:53000';

export const stateFile = (user: UserKey) => `${__dirname}/.auth/${user}.json`;

// A request context signed in as one of the seeded users. Each spec owns its
// contexts and disposes them in afterAll.
export const signedIn = (user: UserKey) =>
  pwRequest.newContext({
    baseURL: BACKEND_URL,
    storageState: stateFile(user),
  });

export const anonymous = () => pwRequest.newContext({ baseURL: BACKEND_URL });

export const channelOf = (user: 'a' | 'b') => USERS[user].channel.id;

const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString();

// The body the composer sends for "Save as draft" on one channel.
export const draftBody = (
  user: 'a' | 'b',
  content: string,
  overrides: Record<string, unknown> = {}
) => ({
  type: 'draft',
  shortLink: false,
  date: inDays(2),
  tags: [],
  posts: [
    {
      type: 'draft',
      integration: { id: channelOf(user) },
      value: [{ content, image: [] }],
      settings: { __type: 'bluesky' },
    },
  ],
  ...overrides,
});

type Minified = { p: { i: string; c: string; g: string }[] };

// GET /posts answers in the minified calendar shape: { p: [{ i, c, g, … }] }.
// Pass `around` for a post dated outside that window: the week around it.
export const listPosts = async (api: APIRequestContext, around?: Date) => {
  const range = around
    ? [
        new Date(around.getTime() - 3 * 86_400_000).toISOString(),
        new Date(around.getTime() + 3 * 86_400_000).toISOString(),
      ]
    : [inDays(-7), inDays(30)];
  const res = await api.get(`/posts?startDate=${range[0]}&endDate=${range[1]}`);
  expect(res.status(), 'GET /posts').toBe(200);
  const body: Minified = await res.json();
  return body.p.map((p) => ({ id: p.i, group: p.g, content: p.c }));
};

export const createDraft = async (
  api: APIRequestContext,
  user: 'a' | 'b',
  content: string,
  // two days ahead unless a test needs a particular slot
  date?: Date
) => {
  const res = await api.post('/posts', {
    data: draftBody(user, content, date ? { date: date.toISOString() } : {}),
  });
  expect(res.status(), `create draft: ${await res.text()}`).toBe(201);
  const post = (await listPosts(api)).find((p) => p.content.includes(content));
  expect(post, 'created draft is listed').toBeTruthy();
  return post!;
};

// Direct database access for state the API cannot build cheaply (hundreds of
// posts, a trial). Stack stores only — see seed.ts.
export const database = () =>
  new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

let throwawayCount = 0;

// A fresh organisation with one signed-in owner, for tests that must push an
// org to a limit without disturbing the seeded ones other specs share.
// `channels` Bluesky channels are created up front. Call `remove` in afterAll.
export const throwawayOrg = async (
  prisma: PrismaClient,
  options: {
    tier: 'STANDARD' | 'PRO' | 'ULTIMATE';
    totalChannels: number;
    channels: number;
    // Platform of the pre-made channels; Bluesky unless a spec needs one
    // the plan includes.
    provider?: string;
    isTrailing?: boolean;
    // A fixed id, for an organisation named in stack.env (PREVIEW_ORGANIZATIONS).
    id?: string;
    // When the organisation signed up; two days ago unless a spec needs a
    // fresh one (AI waits an hour after signup on a trial).
    createdAt?: Date;
  }
) => {
  const tag = `${process.pid}-${Date.now()}-${++throwawayCount}`;
  const email = `throwaway-${tag}@example.com`;
  const password = 'Stack-tests-T-1';
  const org = await prisma.organization.create({
    data: {
      ...(options.id ? { id: options.id } : {}),
      name: `Stack throwaway ${tag}`,
      apiKey: `stack-api-key-${tag}`,
      isTrailing: !!options.isTrailing,
      createdAt: options.createdAt ?? new Date(Date.now() - 2 * 86_400_000),
    },
  });
  const user = await prisma.user.create({
    data: {
      email,
      password: hashSync(password, 10),
      providerName: 'LOCAL',
      name: 'Stack',
      lastName: 'Throwaway',
      timezone: 0,
      activated: true,
      createdAt: new Date(Date.now() - 2 * 86_400_000),
    },
  });
  await prisma.userOrganization.create({
    data: { userId: user.id, organizationId: org.id, role: 'SUPERADMIN' },
  });
  await prisma.subscription.create({
    data: {
      organizationId: org.id,
      subscriptionTier: options.tier,
      period: 'MONTHLY',
      totalChannels: options.totalChannels,
      isLifetime: false,
    },
  });
  const channelIds: string[] = [];
  for (let i = 0; i < options.channels; i++) {
    const id = `stack-throwaway-${tag}-${i}`;
    await prisma.integration.create({
      data: {
        id,
        internalId: `${id}-internal`,
        organizationId: org.id,
        name: `Throwaway ${options.provider ?? 'bluesky'} ${i}`,
        providerIdentifier: options.provider ?? 'bluesky',
        type: 'social',
        token: 'fake-token',
        profile: id,
      },
    });
    channelIds.push(id);
  }

  // Login allows 5 attempts per address; every throwaway signs in from its own.
  const api = await pwRequest.newContext({
    baseURL: BACKEND_URL,
    extraHTTPHeaders: {
      'x-forwarded-for': `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`,
    },
  });
  const res = await api.post('/auth/login', {
    data: { email, password, provider: 'LOCAL' },
  });
  expect(res.status(), `throwaway sign-in: ${await res.text()}`).toBe(200);

  return {
    api,
    orgId: org.id,
    userId: user.id,
    email,
    password,
    channelIds,
    remove: async () => {
      await api.dispose();
      // deleteMany, not delete: cleanup must not fail a test that passed when
      // the row is already gone (seen once in CI on rate-limits.spec).
      await prisma.organization.deleteMany({ where: { id: org.id } });
      await prisma.user.deleteMany({ where: { id: user.id } });
    },
  };
};

// Another signed-in person in an existing organisation, with the given role.
// Call `remove` in the test's finally (the organisation's own cleanup also
// takes the membership, but not the user).
export const addMember = async (
  prisma: PrismaClient,
  organizationId: string,
  role: 'USER' | 'ADMIN'
) => {
  const tag = `${process.pid}-${Date.now()}-${++throwawayCount}`;
  const email = `member-${tag}@example.com`;
  const password = 'Stack-tests-T-1';
  const user = await prisma.user.create({
    data: {
      email,
      password: hashSync(password, 10),
      providerName: 'LOCAL',
      name: 'Stack',
      lastName: 'Member',
      timezone: 0,
      activated: true,
      createdAt: new Date(Date.now() - 2 * 86_400_000),
    },
  });
  await prisma.userOrganization.create({
    data: { userId: user.id, organizationId, role },
  });
  const api = await pwRequest.newContext({
    baseURL: BACKEND_URL,
    extraHTTPHeaders: {
      'x-forwarded-for': `198.19.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`,
    },
  });
  const res = await api.post('/auth/login', {
    data: { email, password, provider: 'LOCAL' },
  });
  expect(res.status(), `member sign-in: ${await res.text()}`).toBe(200);
  return {
    api,
    userId: user.id,
    email,
    remove: async () => {
      await api.dispose();
      await prisma.user.deleteMany({ where: { id: user.id } });
    },
  };
};

// A Postra administrator (User.isSuperAdmin) whose session has done the second
// step: the flag alone no longer opens /admin or impersonation without an
// authenticator code in the session (backend admin-mfa.ts). Sets up the
// authenticator through the real API and keeps the reissued session cookie in
// `who.api`. Returns the secret and the backup codes.
export const makeAdministrator = async (
  prisma: PrismaClient,
  who: { api: APIRequestContext; userId: string }
) => {
  await prisma.user.update({ where: { id: who.userId }, data: { isSuperAdmin: true } });
  // The auth context is cached for a short while; setup answers 403 until the
  // flag lands.
  let setup: Awaited<ReturnType<APIRequestContext['post']>> | undefined;
  await expect
    .poll(
      async () => {
        setup = await who.api.post('/two-factor/setup');
        return setup.status();
      },
      { timeout: 60_000 }
    )
    .toBe(201);
  const { secret } = await setup!.json();
  const enabled = await who.api.post('/two-factor/enable', {
    data: { code: totpCode(secret, totpStep()) },
  });
  expect(enabled.status(), await enabled.text()).toBe(201);
  const { backupCodes } = await enabled.json();
  return { secret, backupCodes: backupCodes as string[] };
};
