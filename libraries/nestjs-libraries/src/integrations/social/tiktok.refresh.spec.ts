import { TiktokProvider } from './tiktok.provider';

// A refused refresh (revoked, expired or already used refresh token) answers
// with an error and no tokens. The provider then read `data.user` of the
// user-info call made with an undefined token and failed with "Cannot read
// properties of undefined (reading 'avatar_url')", so the log never said why
// the channel needed reconnecting.

const json = (body: unknown) =>
  ({ json: async () => (typeof body === 'string' ? JSON.parse(body) : body) }) as unknown as Response;
const realFetch = global.fetch;
afterEach(() => (global.fetch = realFetch));

const answer = (token: unknown, info: unknown) => {
  const calls: string[] = [];
  global.fetch = jest.fn(async (url: any) => {
    calls.push(String(url));
    return String(url).includes('/oauth/token/') ? json(token) : json(info);
  }) as any;
  return calls;
};

const outcome = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e) => `${e.constructor.name}: ${e.message}`
  );

describe('TikTok refreshToken', () => {
  it('names TikTok\'s error when it refuses the refresh token, without asking for the user', async () => {
    const calls = answer(
      { error: 'invalid_grant', error_description: 'Refresh token is invalid', log_id: 'x' },
      {}
    );
    expect(await outcome(new TiktokProvider().refreshToken('rt'))).toBe(
      'Error: TikTok refused the refresh token (invalid_grant)'
    );
    expect(calls.some((u) => u.includes('/user/info/'))).toBe(false);
  });

  // TikTok replaces the refresh token on every refresh and the old one stops
  // working. Throwing here, after TikTok had already answered with new
  // tokens, threw them away: the channel kept a refresh token TikTok had
  // revoked, and the next refresh failed for good. The profile is not what a
  // refresh is for (only the tokens are saved), so its failure is logged and
  // the tokens come back.
  it.each([
    ['an error', { data: {}, error: { code: 'internal_error' } }],
    ['no body', 'not json'],
  ])('keeps the new tokens when the account read after a refresh fails (%s)', async (_, info) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    answer({ access_token: 'at', refresh_token: 'rt2', expires_in: 86400 }, info);
    const details = await new TiktokProvider().refreshToken('rt');
    expect(details).toMatchObject({ accessToken: 'at', refreshToken: 'rt2', expiresIn: 23 * 3600 });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/TikTok .*account.*refresh/));
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/\bat\b|rt2/);
    warn.mockRestore();
  });

  it('keeps the new tokens when the account read throws (network)', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    global.fetch = jest.fn(async (url: any) => {
      if (String(url).includes('/oauth/token/')) return json({ access_token: 'at', refresh_token: 'rt2' });
      throw new TypeError('fetch failed');
    }) as any;
    expect(await new TiktokProvider().refreshToken('rt')).toMatchObject({ accessToken: 'at', refreshToken: 'rt2' });
    warn.mockRestore();
  });

  it('returns the new tokens and the account', async () => {
    answer(
      { access_token: 'at', refresh_token: 'rt2' },
      {
        data: {
          user: { open_id: '-abc-1', display_name: 'Postra', avatar_url: 'p', username: 'postra' },
        },
        error: { code: 'ok' },
      }
    );
    const details = await new TiktokProvider().refreshToken('rt');
    expect(details).toMatchObject({
      accessToken: 'at',
      refreshToken: 'rt2',
      id: 'abc1',
      name: 'Postra',
      username: 'postra',
    });
  });
});

// The stored expiry was a fixed 23 hours whatever TikTok answered. Analytics
// refresh by the stored expiry only, so a shorter lifetime on TikTok's side
// would leave them reading with a dead token (upstream #2429).
describe('TikTok access token lifetime', () => {
  const user = { data: { user: { open_id: 'abc', display_name: 'Postra', avatar_url: 'p', username: 'postra' } } };
  const refreshed = async (expires_in?: unknown) => {
    answer({ access_token: 'at', refresh_token: 'rt2', expires_in }, user);
    return (await new TiktokProvider().refreshToken('rt')).expiresIn;
  };

  it('follows a shorter lifetime TikTok reports', async () => {
    expect(await refreshed(7200)).toBe(7200);
  });

  it("stays at 23 hours for today's 24-hour answer, and when TikTok says nothing", async () => {
    expect(await refreshed(86400)).toBe(23 * 3600);
    expect(await refreshed()).toBe(23 * 3600);
    expect(await refreshed('soon')).toBe(23 * 3600);
  });
});
