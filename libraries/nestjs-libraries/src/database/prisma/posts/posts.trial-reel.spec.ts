/**
 * A Trial Reel on an account without them was accepted, and refused by
 * Instagram only when the post was due. The account is now asked on
 * scheduling; an unclear answer never stops the customer.
 */
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { sanitize: (v: string) => v },
}));
jest.mock('nostr-tools', () => ({
  getPublicKey: jest.fn(),
  Relay: class {},
  finalizeEvent: jest.fn(),
  SimplePool: class {},
}));
const cache = new Map<string, string>();
const ttl = new Map<string, number>();
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: async (key: string) => cache.get(key) ?? null,
    set: async (key: string, value: string, _ex: string, seconds: number) => {
      cache.set(key, value);
      ttl.set(key, seconds);
    },
  },
}));

import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import {
  InstagramProvider,
  TRIAL_REEL_REFUSED,
} from '@gitroom/nestjs-libraries/integrations/social/instagram.provider';
import { InstagramStandaloneProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.standalone.provider';

const refusal = (error_subcode: number) =>
  new Response(JSON.stringify({ error: { code: 10, error_subcode } }), {
    status: 400,
  });

const check = async (
  answer: () => Promise<Response>,
  { provider = new InstagramProvider() as any, trial = true as boolean | string } = {}
) => {
  const http = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(answer as any)
    .mockClear();
  jest
    .spyOn(AuthService, 'decryptIntegrationToken')
    .mockImplementation((v: string) => v);
  const channel = {
    id: 'i1',
    providerIdentifier: provider.identifier,
    name: 'I',
    additionalSettings: '[]',
  };
  const s = Object.create(PostsService.prototype) as PostsService;
  Object.assign(s, {
    _integrationService: {
      getIntegrationsByIds: async () => [channel],
      getIntegrationById: async () => ({
        ...channel,
        internalId: 'ig-1',
        token: 'page___user',
        refreshNeeded: false,
      }),
    },
    _integrationManager: { getSocialIntegration: () => provider },
  });
  const [result] = await s.validatePosts('org', [
    {
      integration: { id: 'i1' },
      settings: { post_type: 'post', is_trial_reel: trial, collaborators: [] },
      value: [
        { content: '<p>Hi</p>', image: [{ path: 'https://cdn.test/a.mp4' }] },
      ],
    },
  ] as any);
  return { errors: result.errors, http };
};

beforeEach(() => {
  cache.clear();
  ttl.clear();
  jest.restoreAllMocks();
});

it.each([
  [new InstagramProvider(), 'https://graph.facebook.com/'],
  [new InstagramStandaloneProvider(), 'https://graph.instagram.com/'],
])('refuses on scheduling, with the way out (%#)', async (provider, host) => {
  const { errors, http } = await check(async () => refusal(2207081), {
    provider,
  });
  expect(errors).toBe(TRIAL_REEL_REFUSED);
  const url = new URL(http.mock.calls[0][0] as string);
  expect(url.href.startsWith(host)).toBe(true);
  expect(url.pathname).toMatch(/\/ig-1\/media$/);
  expect(url.searchParams.get('access_token')).toBe('page');
  expect(url.searchParams.get('trial_params')).toContain('MANUAL');
});

it('asks once, and forgets a no sooner than a yes', async () => {
  await check(async () => refusal(2207081));
  expect(ttl.get('trial-reel:i1')).toBe(600);
  const again = await check(async () => refusal(2207081));
  expect(again.errors).toBe(TRIAL_REEL_REFUSED);
  expect(again.http).not.toHaveBeenCalled();

  cache.clear();
  const yes = await check(async () => new Response('{"id":"1"}'));
  expect(yes.errors).toBe(true);
  expect(ttl.get('trial-reel:i1')).toBe(86_400);
});

it('lets the post through when the answer is unclear', async () => {
  expect((await check(async () => refusal(2207052))).errors).toBe(true);
  const down = async () => {
    throw new Error('timeout');
  };
  expect((await check(down)).errors).toBe(true);
  expect(cache.size).toBe(0);
});

it('checks the option sent as text too, which publishing takes as on', async () => {
  const { errors } = await check(async () => refusal(2207081), {
    trial: 'true',
  });
  expect(errors).toBe(TRIAL_REEL_REFUSED);
});

it('asks nothing for a regular Reel', async () => {
  const { errors, http } = await check(async () => refusal(2207081), {
    trial: false,
  });
  expect(errors).toBe(true);
  expect(http).not.toHaveBeenCalled();
});

it('gives the same message when Instagram refuses at publishing', () => {
  expect(
    new InstagramProvider().handleErrors(
      JSON.stringify({ error: { error_subcode: 2207081 } }),
      400
    )
  ).toEqual({ type: 'bad-body', value: TRIAL_REEL_REFUSED });
});

it.each([
  [6, false],
  [199, false],
  [200, true],
  [undefined, true],
])('the composer offers it by followers: %s → %s', async (followers, offered) => {
  const http = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(
      async () => new Response(JSON.stringify({ followers_count: followers }))
    );
  http.mockClear();
  expect(
    await new InstagramProvider().trialReels('page___user', undefined, 'ig-1')
  ).toEqual({ offered });
  expect(
    await new InstagramStandaloneProvider().trialReels('t', undefined, 'ig-1')
  ).toEqual({ offered });
  expect(http.mock.calls.map(([url]) => new URL(url as string).host)).toEqual([
    'graph.facebook.com',
    'graph.instagram.com',
  ]);
});

it('the composer keeps offering it when Instagram does not answer', async () => {
  jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('timeout'));
  expect(
    await new InstagramProvider().trialReels('t', undefined, 'ig-1')
  ).toEqual({ offered: true });
});
