import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { AuthService } from './auth.service';
import { providerOwnsAddress } from './sign-in-address';

// "Continue with Google" with the Google account of an address that already
// has a Postra account with a password signed nobody in. When Google or Apple
// owns the address, the account is now signed in and the provider connected
// to it; a password account nobody confirmed goes to the owner of the
// address; otherwise nothing changes.

type Account = {
  id: string;
  email: string;
  activated: boolean;
  suspendedAt?: Date | null;
};

const harness = (account: Account | null, providerUser: object) => {
  const linked = new Map<string, string>();
  const calls = {
    link: jest.fn(),
    takeOver: jest.fn(),
    mail: jest.fn().mockResolvedValue(undefined),
  };
  const s = Object.create(AuthService.prototype);
  Object.assign(s, {
    _logger: { error: jest.fn(), warn: jest.fn() },
    _userService: {
      getUserByProvider: async (sub: string, provider: string) => {
        const userId = linked.get(`${provider}:${sub}`);
        return userId && account ? { ...account, id: userId } : null;
      },
      getUserByEmail: async (email: string) =>
        account && email === account.email ? account : null,
      getOtherAccountProvider: async (email: string) =>
        account && email === account.email ? 'LOCAL' : null,
      linkIdentity: async (userId: string, provider: string, sub: string, email: string) => {
        calls.link(userId, provider, sub, email);
        linked.set(`${provider}:${sub}`, userId);
      },
      takeOverUnconfirmed: async (userId: string) => {
        calls.takeOver(userId);
        if (account) account.activated = true;
      },
      // One transaction in the real service: confirmed is read under the
      // account's lock, then the take-over and the connection.
      connectToPasswordAccount: async (userId: string, provider: string, sub: string, email: string) => {
        const wasConfirmed = !!account?.activated;
        const key = `${provider}:${sub}`;
        if (linked.has(key)) return { wasConfirmed, connected: false };
        if (!wasConfirmed) {
          calls.takeOver(userId);
          if (account) account.activated = true;
        }
        calls.link(userId, provider, sub, email);
        linked.set(key, userId);
        return { wasConfirmed, connected: true };
      },
    },
    _emailService: { sendEmailSync: calls.mail },
    _providerManager: {
      getProvider: () => ({
        getToken: async () => 'access',
        getUser: async () => providerUser,
        verifyIdToken: async () => providerUser,
      }),
    },
    canRegister: async () => true,
    // A session for whoever it is given; a suspended account gets none, as
    // the real jwt() does.
    jwt: async (user: Account) => {
      if (user.suspendedAt) throw new Error('This account is suspended.');
      return `session-of-${user.id}`;
    },
  });
  return { s, calls, linked };
};

const redis = ioRedis as any;
const originalGetdel = redis.getdel;
beforeEach(() => {
  redis.getdel = async (key: string) => (key.startsWith('auth-state:') ? 'nonce' : null);
});
afterAll(() => {
  redis.getdel = originalGetdel;
});

const web = (s: any, provider = 'GOOGLE') =>
  s.checkExists(provider, 'code', undefined, 'state', 'nonce');

const confirmed = (email: string): Account => ({ id: 'u-1', email, activated: true });

describe('Continue with Google on the web, at an address with a password account', () => {
  it('a Gmail address: signed in, Google connected, the owner told by mail', async () => {
    const { s, calls } = harness(confirmed('owner@gmail.com'), {
      id: 'g-1',
      email: 'Owner@Gmail.com',
      verified: true,
    });
    expect(await web(s)).toEqual({ jwt: 'session-of-u-1' });
    expect(calls.link).toHaveBeenCalledWith('u-1', 'GOOGLE', 'g-1', 'owner@gmail.com');
    expect(calls.takeOver).not.toHaveBeenCalled();
    expect(calls.mail).toHaveBeenCalledTimes(1);
    expect(calls.mail.mock.calls[0][0]).toBe('owner@gmail.com');
    expect(calls.mail.mock.calls[0][1]).toBe('Google was connected to your Postra account');
  });

  it('a Google Workspace address (verified, hd): signed in and connected', async () => {
    const { s, calls } = harness(confirmed('kris@company.co.uk'), {
      id: 'g-2',
      email: 'kris@company.co.uk',
      verified: true,
      hostedDomain: 'company.co.uk',
    });
    expect(await web(s)).toEqual({ jwt: 'session-of-u-1' });
    expect(calls.link).toHaveBeenCalledWith('u-1', 'GOOGLE', 'g-2', 'kris@company.co.uk');
  });

  it('the next time, Google alone signs in: no second connection, no second mail', async () => {
    const { s, calls } = harness(confirmed('owner@gmail.com'), {
      id: 'g-1',
      email: 'owner@gmail.com',
      verified: true,
    });
    await web(s);
    expect(await web(s)).toEqual({ jwt: 'session-of-u-1' });
    expect(calls.link).toHaveBeenCalledTimes(1);
    expect(calls.mail).toHaveBeenCalledTimes(1);
  });

  it('nobody confirmed the account: it goes to the Google owner, password and sessions gone', async () => {
    const account: Account = { id: 'u-9', email: 'owner@gmail.com', activated: false };
    const { s, calls } = harness(account, { id: 'g-9', email: 'owner@gmail.com', verified: true });
    expect(await web(s)).toEqual({ jwt: 'session-of-u-9' });
    expect(calls.takeOver).toHaveBeenCalledWith('u-9');
    expect(calls.link).toHaveBeenCalledWith('u-9', 'GOOGLE', 'g-9', 'owner@gmail.com');
    // Nothing was connected to an account someone was using.
    expect(calls.mail).not.toHaveBeenCalled();
  });

  it('Google is not authoritative for the address: nobody signed in, nothing connected', async () => {
    const { s, calls } = harness(confirmed('owner@example.com'), {
      id: 'g-3',
      email: 'owner@example.com',
      verified: true,
    });
    expect(await web(s)).toEqual({ passwordAccount: true });
    expect(calls.link).not.toHaveBeenCalled();
    expect(calls.takeOver).not.toHaveBeenCalled();
  });

  it('a suspended account gets no session and nothing connected', async () => {
    const { s, calls } = harness(
      { ...confirmed('owner@gmail.com'), suspendedAt: new Date() },
      { id: 'g-4', email: 'owner@gmail.com', verified: true }
    );
    await expect(web(s)).rejects.toThrow('suspended');
    expect(calls.link).not.toHaveBeenCalled();
    expect(calls.mail).not.toHaveBeenCalled();
  });
});

describe('the same rules in the mobile app', () => {
  it('Google from the app, a Gmail address: signed in and connected', async () => {
    const { s, calls } = harness(confirmed('owner@gmail.com'), {
      id: 'g-5',
      email: 'owner@gmail.com',
    });
    expect(await s.googleNativeLogin('id-token')).toMatchObject({
      jwt: 'session-of-u-1',
      created: false,
    });
    expect(calls.link).toHaveBeenCalledWith('u-1', 'GOOGLE', 'g-5', 'owner@gmail.com');
  });

  it('Google from the app, an address Google does not own: still a password account', async () => {
    const { s, calls } = harness(confirmed('owner@example.com'), {
      id: 'g-6',
      email: 'owner@example.com',
    });
    expect(await s.googleNativeLogin('id-token')).toEqual({ error: 'password_account' });
    expect(calls.link).not.toHaveBeenCalled();
  });
});

describe('when Google or Apple is trusted with the address', () => {
  it.each([
    ['GOOGLE', { email: 'a@gmail.com', verified: true }, true],
    ['GOOGLE', { email: 'A@GMAIL.COM', verified: true }, true],
    ['GOOGLE', { email: 'a@company.com', verified: true, hostedDomain: 'company.com' }, true],
    ['GOOGLE', { email: 'a@company.com', verified: true }, false],
    ['GOOGLE', { email: 'a@gmail.com', verified: false }, false],
    ['GOOGLE', { email: 'a@company.com', verified: false, hostedDomain: 'company.com' }, false],
    ['APPLE', { email: 'a@icloud.com', verified: true }, true],
    ['APPLE', { email: 'a@company.com', verified: true }, true],
    // "Work & School" accounts Apple did not verify.
    ['APPLE', { email: 'a@school.edu', verified: false }, false],
    ['APPLE', { email: 'x1y2@privaterelay.appleid.com', verified: true }, false],
    ['GITHUB', { email: 'a@gmail.com', verified: true }, false],
  ])('%s %o -> %s', (provider, identity, expected) => {
    expect(providerOwnsAddress(provider, { id: 's', ...identity } as any)).toBe(expected);
  });
});
