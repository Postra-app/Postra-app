const currentHandle = jest.fn();
jest.mock('@gitroom/nestjs-libraries/integrations/instance.fetch', () => ({
  ...jest.requireActual('@gitroom/nestjs-libraries/integrations/instance.fetch'),
  blueskyCurrentHandle: (did: string) => currentHandle(did),
}));
jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));

process.env.JWT_SECRET = process.env.JWT_SECRET || 'stack-test-secret';

import { BskyAgent } from '@atproto/api';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import {
  blueskyConnectError,
  blueskyLoginIdentifier,
  BlueskyProvider,
  loginRefusedCredentials,
} from './bluesky.provider';

// A Bluesky outage (502 from its load balancer) flagged channels "reconnect
// needed" and failed every following post; only a refusal of the
// credentials should (upstream 0b26c98e).
describe('Bluesky login failures', () => {
  it('a 4xx refusal means the credentials are broken', () => {
    for (const status of [400, 401, 403]) {
      expect(loginRefusedCredentials({ status })).toBe(true);
    }
  });

  it('an outage, rate limit or network error does not', () => {
    for (const err of [{ status: 429 }, { status: 500 }, { status: 502 }, new Error('fetch failed'), undefined]) {
      expect(loginRefusedCredentials(err)).toBe(false);
    }
  });

  describe('when publishing (getAgent)', () => {
    const integration = {
      customInstanceDetails: AuthService.encryptSecret(
        JSON.stringify({ service: 'https://bsky.social', identifier: 'a.bsky.social', password: 'x' })
      ),
    } as any;
    const login = jest.spyOn(BskyAgent.prototype, 'login');
    afterAll(() => login.mockRestore());

    it('a 502 from Bluesky is passed on as an outage, not "reconnect needed"', async () => {
      const outage = Object.assign(new Error('UpstreamFailure'), { status: 502 });
      login.mockRejectedValueOnce(outage);
      const failure = await (new BlueskyProvider() as any).getAgent(integration).catch((e: unknown) => e);
      expect(failure).toBe(outage);
      expect(failure).not.toBeInstanceOf(RefreshToken);
    });

    it('a 401 still asks for the channel to be reconnected', async () => {
      login.mockRejectedValueOnce(Object.assign(new Error('AuthFactorTokenRequired'), { status: 401 }));
      await expect((new BlueskyProvider() as any).getAgent(integration)).rejects.toBeInstanceOf(RefreshToken);
    });
  });
});

// The service URL comes from the client inside `code`,
// and the server logged in there with the user's credentials — a request to
// any host, internal ones included.
describe('Bluesky connect with a service URL', () => {
  const login = jest.spyOn(BskyAgent.prototype, 'login');
  afterAll(() => login.mockRestore());
  const code = (service: string) =>
    Buffer.from(JSON.stringify({ service, identifier: 'a.bsky.social', password: 'x' })).toString('base64');

  it('never contacts a service that is not a public HTTPS host', async () => {
    login.mockClear();
    for (const service of ['http://127.0.0.1:2583', 'http://169.254.169.254', 'https://localhost']) {
      const result = await new BlueskyProvider()
        .authenticate({ code: code(service), codeVerifier: '' })
        .catch((e: unknown) => e);
      expect(result).not.toHaveProperty('accessToken');
    }
    expect(login).not.toHaveBeenCalled();
  });
});

// Upstream 1e63edd83, 717a1b354: a handle typed with "@" connected nowhere
// ("Invalid credentials"), and after a few tries Bluesky's rate limit read as
// wrong credentials too.
describe('Bluesky login identifier and connect errors', () => {
  it('drops a leading "@" and spaces from the handle', () => {
    expect(blueskyLoginIdentifier('  @postra.bsky.social ')).toBe('postra.bsky.social');
    expect(blueskyLoginIdentifier('me@example.com')).toBe('me@example.com');
    expect(blueskyLoginIdentifier(undefined)).toBe('');
  });

  it('logs in with the normalised handle when publishing, though the stored one has "@"', async () => {
    const login = jest.spyOn(BskyAgent.prototype, 'login').mockResolvedValueOnce({} as any);
    const integration = {
      customInstanceDetails: AuthService.encryptSecret(
        JSON.stringify({ service: 'https://bsky.social', identifier: '@a.bsky.social', password: 'x' })
      ),
    } as any;
    await (new BlueskyProvider() as any).getAgent(integration);
    expect(login).toHaveBeenCalledWith({ identifier: 'a.bsky.social', password: 'x' });
    login.mockRestore();
  });

  it('says why connecting failed when Bluesky says', () => {
    expect(blueskyConnectError({ error: 'RateLimitExceeded' })).toMatch(/temporarily refusing logins/);
    expect(blueskyConnectError({ error: 'XRPCNotSupported' })).toMatch(/Service URL/);
    expect(blueskyConnectError({ error: 'AuthenticationRequired' })).toBe('Invalid credentials');
  });
});

// A customer moves from name.bsky.social to their own domain: the stored
// handle is refused, the app password still works.
describe('Bluesky after the handle was changed', () => {
  const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
  const refused = Object.assign(new Error('AuthenticationRequired'), { status: 401 });
  const integration = {
    internalId: did,
    customInstanceDetails: AuthService.encryptSecret(
      JSON.stringify({ service: 'https://bsky.social', identifier: 'old.bsky.social', password: 'x' })
    ),
  } as any;
  const getAgent = () => (new BlueskyProvider() as any).getAgent(integration);
  let login: jest.SpyInstance;
  beforeEach(() => {
    login = jest.spyOn(BskyAgent.prototype, 'login');
    currentHandle.mockReset();
  });
  afterEach(() => login.mockRestore());

  it('tells the new handle along with the published post', async () => {
    login.mockImplementationOnce(async function (this: BskyAgent) {
      Object.defineProperty(this, 'session', { value: { did, handle: 'shop.example.com' } });
      return { data: { did } };
    });
    const post = jest.spyOn(BskyAgent.prototype, 'post').mockResolvedValueOnce({ uri: 'at://x/y/z', cid: 'c', commit: {} } as any);
    const [sent] = await new BlueskyProvider().post(did, 't', [{ id: 'p1', message: 'Hello', settings: {}, media: [] }] as any, integration);
    post.mockRestore();
    expect(sent).toMatchObject({ id: 'p1', username: 'shop.example.com' });
  });

  it('signs in with the new handle', async () => {
    currentHandle.mockResolvedValue('shop.example.com');
    login.mockRejectedValueOnce(refused).mockResolvedValueOnce({ data: { did } });
    await getAgent();
    expect(currentHandle).toHaveBeenCalledWith(did);
    expect(login).toHaveBeenLastCalledWith({ identifier: 'shop.example.com', password: 'x' });
  });

  it('asks to reconnect when the handle is the same or unknown, without a second try', async () => {
    for (const handle of ['old.bsky.social', null]) {
      login.mockClear();
      currentHandle.mockResolvedValue(handle);
      login.mockRejectedValueOnce(refused);
      await expect(getAgent()).rejects.toBeInstanceOf(RefreshToken);
      expect(login).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses a session of another account', async () => {
    currentHandle.mockResolvedValue('shop.example.com');
    login.mockRejectedValueOnce(refused).mockResolvedValueOnce({ data: { did: 'did:plc:other' } });
    await expect(getAgent()).rejects.toBeInstanceOf(RefreshToken);
  });

  it('asks to reconnect when the new handle is refused too', async () => {
    currentHandle.mockResolvedValue('shop.example.com');
    login.mockRejectedValue(refused);
    await expect(getAgent()).rejects.toBeInstanceOf(RefreshToken);
    expect(login).toHaveBeenCalledTimes(2);
  });

  it('keeps the channel when the second sign-in or the lookup meets an outage', async () => {
    currentHandle.mockResolvedValue('shop.example.com');
    for (const status of [429, 502]) {
      login
        .mockRejectedValueOnce(refused)
        .mockRejectedValueOnce(Object.assign(new Error('busy'), { status }));
      await expect(getAgent()).rejects.toThrow('busy');
    }
    currentHandle.mockRejectedValue(new Error('directory down'));
    login.mockRejectedValueOnce(refused);
    await expect(getAgent()).rejects.toThrow('directory down');
  });

  it('does not look the handle up during an outage', async () => {
    login.mockRejectedValueOnce(Object.assign(new Error('down'), { status: 502 }));
    await expect(getAgent()).rejects.toThrow('down');
    expect(currentHandle).not.toHaveBeenCalled();
  });
});
