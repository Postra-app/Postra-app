import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { AuthController } from '@gitroom/backend/api/routes/auth.controller';
import { AuthService } from './auth.service';

// The cookie that ties a sign-in to its browser is one per browser. A second
// tab (or a second press) used to replace its value, and the sign-in started
// first was refused when it came back from the provider.

const redis = ioRedis as any;
const original = { set: redis.set, getdel: redis.getdel };
let store: Map<string, string>;
beforeEach(() => {
  store = new Map();
  redis.set = async (key: string, value: string) => {
    store.set(key, value);
    return 'OK';
  };
  redis.getdel = async (key: string) => {
    const value = store.get(key) ?? null;
    store.delete(key);
    return value;
  };
});
afterEach(() => {
  redis.set = original.set;
  redis.getdel = original.getdel;
});

const service = () => {
  const s = Object.create(AuthService.prototype);
  Object.assign(s, {
    _providerManager: {
      getProvider: () => ({
        generateLink: (_query: unknown, state: string) => state,
        getToken: async () => 'access',
        getUser: async () => ({ id: 'g-1', email: 'new@example.com', verified: true }),
      }),
    },
    _organizationService: { getCount: async () => 4 },
    _userService: {
      getUserByEmail: async (): Promise<null> => null,
      getUserByNormalizedEmail: async (): Promise<null> => null,
      getUserByProvider: async (): Promise<null> => null,
    },
  });
  return s;
};

const finish = (s: any, state: string, nonce: string) =>
  s.checkExists('GOOGLE', 'code', undefined, state, nonce);

it('a sign-in started in one tab still finishes after another tab started its own', async () => {
  const s = service();
  const first = await s.oauthLink('GOOGLE', {});
  const second = await s.oauthLink('GOOGLE', {}, first.nonce);
  // The browser holds what the last answer set.
  await expect(finish(s, first.link, second.nonce)).resolves.toMatchObject({ token: 'access' });
  await expect(finish(s, second.link, second.nonce)).resolves.toMatchObject({ token: 'access' });
});

it('each link is still spent once, and another browser cannot finish it', async () => {
  const s = service();
  const mine = await s.oauthLink('GOOGLE', {});
  const other = await s.oauthLink('GOOGLE', {});
  expect(other.nonce).not.toBe(mine.nonce);
  await expect(finish(s, mine.link, other.nonce)).rejects.toThrow('Invalid or expired state');
  await expect(finish(s, mine.link, mine.nonce)).rejects.toThrow('Invalid or expired state');
});

it.each(['', 'short', 'x'.repeat(32), `${'a'.repeat(32)}\n`])(
  'a cookie that is not one of ours is replaced (%j)',
  async (cookie) => {
    const { nonce } = await service().oauthLink('GOOGLE', {}, cookie);
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(nonce).not.toBe(cookie);
  }
);

// The browser's side of it: the answer to the first tab must leave the cookie
// for the second one.
it('finishing one sign-in leaves the cookie for the other tab', async () => {
  const cookies: Record<string, string> = {};
  const response: any = {
    cookie: (name: string, value: string) => ((cookies[name] = value), response),
    clearCookie: (name: string) => (delete cookies[name], response),
    status: () => response,
    type: () => response,
    header: () => response,
    send: (body: unknown) => (response.body = body),
    json: (body: unknown) => (response.body = body),
  };
  const auth = service();
  auth.getOrgFromCookie = (): undefined => undefined;
  const controller = new AuthController(auth, {} as any, {} as any, {} as any);
  const request = () => ({ cookies: { ...cookies } }) as any;

  const first = await controller.oauthLink(request(), 'GOOGLE', {}, response);
  const second = await controller.oauthLink(request(), 'GOOGLE', {}, response);
  for (const state of [first, second]) {
    await controller.oauthExists(request(), 'code', '', state as string, 'GOOGLE', response);
    expect(response.body).toMatchObject({ token: 'access' });
  }
});
