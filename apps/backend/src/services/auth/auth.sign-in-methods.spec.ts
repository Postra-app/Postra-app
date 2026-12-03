import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { AuthService } from './auth.service';
import { CONNECT_STATE_PREFIX } from './sign-in-address';

// Settings → Sign-in methods. A signed-in person connects Google to their
// account through Google's sign-in page, and an account without a password
// gets a link to set one by mail. A round trip started for one account, in
// one browser, finishes only for that account in that browser, and a Google
// account that already signs in to another Postra account stays there.

type Account = { id: string; email: string; password?: string | null };

const harness = (owners: Record<string, string> = {}) => {
  const store = new Map<string, string>();
  const calls = {
    link: jest.fn(),
    mail: jest.fn().mockResolvedValue(true),
  };
  const accounts: Record<string, Account> = {
    'u-1': { id: 'u-1', email: 'owner@example.com', password: null },
    'u-2': { id: 'u-2', email: 'other@example.com', password: 'hash' },
    'u-3': { id: 'u-3', email: 'shared@example.com', password: null },
  };
  const s = Object.create(AuthService.prototype);
  Object.assign(s, {
    _logger: { error: jest.fn(), warn: jest.fn() },
    _userService: {
      getUserById: async (id: string) => accounts[id] ?? null,
      // shared@example.com also has an account made with a password.
      passwordAccountElsewhere: async (_id: string, email: string) =>
        email === 'shared@example.com',
      getUserByProvider: async (sub: string, provider: string) => {
        const userId = owners[`${provider}:${sub}`];
        return userId ? accounts[userId] : null;
      },
      linkIdentity: async (userId: string, provider: string, sub: string, email: string) => {
        calls.link(userId, provider, sub, email);
        owners[`${provider}:${sub}`] = userId;
      },
    },
    _emailService: { sendEmailSync: calls.mail },
    _providerManager: {
      getProvider: () => ({
        generateLink: async (_q: unknown, state: string) => `https://accounts.example/?state=${state}`,
        getToken: async () => 'access',
        getUser: async () => ({ id: 'g-1', email: 'Me@Gmail.com', verified: true }),
      }),
    },
  });
  return { s, calls, store };
};

// The link to set a password is a signed reset token.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'sign-in-methods-test-secret';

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
afterAll(() => {
  redis.set = original.set;
  redis.getdel = original.getdel;
});

const me = { id: 'u-1', email: 'owner@example.com' };

describe('connecting Google from Settings', () => {
  it('the link carries a connect state, kept with the account and the browser nonce', async () => {
    const { s } = harness();
    const { link, nonce } = await s.connectLink('GOOGLE', 'u-1');
    const state = new URL(link).searchParams.get('state')!;
    expect(state.startsWith(CONNECT_STATE_PREFIX)).toBe(true);
    // The callback page treats every `auth-` state as "not a channel".
    expect(state.startsWith('auth-')).toBe(true);
    expect(JSON.parse(store.get(`auth-connect:${state}`)!)).toEqual({
      nonce,
      userId: 'u-1',
      provider: 'GOOGLE',
    });
    // Not a sign-in state: /auth/oauth/:provider/exists cannot use it.
    expect(store.has(`auth-state:${state}`)).toBe(false);
  });

  it('Apple cannot be connected from the browser (no redirect flow)', async () => {
    const { s } = harness();
    await expect(s.connectLink('APPLE', 'u-1')).rejects.toThrow('Unknown provider');
  });

  it('back from Google: connected to this account, and the owner is told by mail', async () => {
    const { s, calls } = harness();
    const { link, nonce } = await s.connectLink('GOOGLE', 'u-1');
    const state = new URL(link).searchParams.get('state')!;
    expect(await s.connectFinish('GOOGLE', 'code', state, nonce, me)).toBe('connected');
    expect(calls.link).toHaveBeenCalledWith('u-1', 'GOOGLE', 'g-1', 'me@gmail.com');
    expect(calls.mail).toHaveBeenCalledTimes(1);
    expect(calls.mail.mock.calls[0][0]).toBe('owner@example.com');
    expect(calls.mail.mock.calls[0][1]).toBe('Google was connected to your Postra account');
  });

  it('the state works once', async () => {
    const { s } = harness();
    const { link, nonce } = await s.connectLink('GOOGLE', 'u-1');
    const state = new URL(link).searchParams.get('state')!;
    await s.connectFinish('GOOGLE', 'code', state, nonce, me);
    await expect(s.connectFinish('GOOGLE', 'code', state, nonce, me)).rejects.toThrow(
      'Invalid or expired state'
    );
  });

  it('another browser (no or a different nonce) is refused, and nothing is connected', async () => {
    const { s, calls } = harness();
    const { link } = await s.connectLink('GOOGLE', 'u-1');
    const state = new URL(link).searchParams.get('state')!;
    await expect(s.connectFinish('GOOGLE', 'code', state, 'other', me)).rejects.toThrow(
      'Invalid or expired state'
    );
    expect(calls.link).not.toHaveBeenCalled();
  });

  it('a round trip started for another account is refused', async () => {
    const { s, calls } = harness();
    const { link, nonce } = await s.connectLink('GOOGLE', 'u-2');
    const state = new URL(link).searchParams.get('state')!;
    await expect(s.connectFinish('GOOGLE', 'code', state, nonce, me)).rejects.toThrow(
      'Invalid or expired state'
    );
    expect(calls.link).not.toHaveBeenCalled();
  });

  it('a sign-in state cannot finish a connection', async () => {
    const { s, calls } = harness();
    store.set('auth-state:auth-abc', 'nonce');
    await expect(s.connectFinish('GOOGLE', 'code', 'auth-abc', 'nonce', me)).rejects.toThrow(
      'Invalid or expired state'
    );
    expect(calls.link).not.toHaveBeenCalled();
  });

  it('a Google account that signs in to another Postra account stays there', async () => {
    const { s, calls } = harness({ 'GOOGLE:g-1': 'u-2' });
    const { link, nonce } = await s.connectLink('GOOGLE', 'u-1');
    const state = new URL(link).searchParams.get('state')!;
    expect(await s.connectFinish('GOOGLE', 'code', state, nonce, me)).toBe('taken');
    expect(calls.link).not.toHaveBeenCalled();
    expect(calls.mail).not.toHaveBeenCalled();
  });

  it('already connected to this account: nothing changes, no mail', async () => {
    const { s, calls } = harness({ 'GOOGLE:g-1': 'u-1' });
    const { link, nonce } = await s.connectLink('GOOGLE', 'u-1');
    const state = new URL(link).searchParams.get('state')!;
    expect(await s.connectFinish('GOOGLE', 'code', state, nonce, me)).toBe('already');
    expect(calls.link).not.toHaveBeenCalled();
    expect(calls.mail).not.toHaveBeenCalled();
  });
});

describe('setting a password from Settings', () => {
  it('an account without a password gets a link to the password page at its own address', async () => {
    const { s, calls } = harness();
    expect(await s.sendSetPasswordMail('u-1')).toBe('sent');
    expect(calls.mail).toHaveBeenCalledTimes(1);
    expect(calls.mail.mock.calls[0][0]).toBe('owner@example.com');
    expect(calls.mail.mock.calls[0][1]).toBe('Set a password for your Postra account');
    expect(calls.mail.mock.calls[0][2]).toContain('/auth/forgot/');
    // The page says "Set a password", not "Forgot Password" (E2E-11-543).
    expect(calls.mail.mock.calls[0][2]).toMatch(/\/auth\/forgot\/[^"?]+\?set=1/);
  });

  it('no password where another account at the address signs in with one (it would open that one)', async () => {
    const { s, calls } = harness();
    expect(await s.sendSetPasswordMail('u-3')).toBe('address_taken');
    expect(calls.mail).not.toHaveBeenCalled();
  });

  it('an account with a password is told to change it the usual way', async () => {
    const { s, calls } = harness();
    expect(await s.sendSetPasswordMail('u-2')).toBe('has_password');
    expect(calls.mail).not.toHaveBeenCalled();
  });
});
