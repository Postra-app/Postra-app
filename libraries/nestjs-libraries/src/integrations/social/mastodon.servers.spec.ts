const guarded = jest.fn();
jest.mock('undici', () => ({
  ...jest.requireActual('undici'),
  fetch: (...args: unknown[]) => guarded(...args),
}));

import { mastodonServer, mastodonUrlOf } from './mastodon.server';
import { MastodonProvider } from './mastodon.provider';

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe('the server in what a person types', () => {
  it.each([
    ['fosstodon.org', 'fosstodon.org'],
    [' Fosstodon.org ', 'fosstodon.org'],
    ['https://fosstodon.org/@anna', 'fosstodon.org'],
    ['@anna@fosstodon.org', 'fosstodon.org'],
    ['mastodon.social', 'mastodon.social'],
  ])('%s', (typed, server) => expect(mastodonServer(typed)).toBe(server));

  it.each([
    '',
    'anna',
    'localhost',
    'http://127.0.0.1/',
    '2130706433',
    '0x7f.1',
    '[::1]',
    'redis:6379',
    'https://fosstodon.org:8443',
    'https://user:pass@fosstodon.org',
  ])('refuses "%s"', (typed) => expect(mastodonServer(typed)).toBeNull());

  it('refuses a list: the same parameter sent twice', () =>
    expect(mastodonServer(['fosstodon.org', 'a.example'])).toBeNull());
});

it('reads no server from an id sent as a list', () => {
  delete process.env.MASTODON_URL;
  expect(mastodonUrlOf(['1@fosstodon.org', '2@a.example'])).toBe(
    'https://mastodon.social'
  );
});

describe('a Mastodon account on another server', () => {
  const provider = new MastodonProvider();
  const plain = jest.spyOn(globalThis, 'fetch');
  const client = {
    client_id: 'their-id',
    client_secret: 'their-secret',
    instanceUrl: 'https://fosstodon.org',
  };

  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://app.example.com';
    delete process.env.MASTODON_URL;
    process.env.MASTODON_CLIENT_ID = 'our-id';
    guarded.mockReset();
    plain.mockReset();
  });
  afterAll(() => plain.mockRestore());

  it('refuses a list with the sentence, not with a crash', async () => {
    await expect(
      provider.registerOnServer(['fosstodon.org', 'a.example'] as never)
    ).rejects.toThrow('Not the address of a Mastodon server');
    expect(guarded).not.toHaveBeenCalled();
  });

  it('registers there through the guarded fetch, with a form that server can read', async () => {
    guarded.mockResolvedValue(
      answer({ client_id: 'their-id', client_secret: 'their-secret' })
    );
    expect(await provider.registerOnServer('@anna@fosstodon.org')).toEqual(client);
    const [url, init] = guarded.mock.calls[0];
    expect(url).toBe('https://fosstodon.org/api/v1/apps');
    const type = new Headers(init.headers).get('content-type')!;
    const form = await new Response(init.body, {
      headers: { 'content-type': type },
    }).formData();
    expect(form.get('redirect_uris')).toBe(
      'https://app.example.com/integrations/social/mastodon'
    );
    expect(plain).not.toHaveBeenCalled();
  });

  it('keeps our own keys on mastodon.social', async () => {
    expect(await provider.registerOnServer('mastodon.social')).toBeUndefined();
    expect((await provider.generateAuthUrl()).url).toMatch(
      /^https:\/\/mastodon\.social\/oauth\/authorize\?client_id=our-id&/
    );
    expect(guarded).not.toHaveBeenCalled();
  });

  it.each([
    ['refuses', answer({ error: 'no' }, 403)],
    ['answers without keys', answer({})],
  ])('fails when the server %s', async (_name, response) => {
    guarded.mockResolvedValue(response);
    await expect(provider.registerOnServer('fosstodon.org')).rejects.toThrow(
      'did not register'
    );
  });

  it('names the server in the account id, so the same number elsewhere is another channel', async () => {
    guarded.mockImplementation(async (url: string) =>
      url.endsWith('/oauth/token')
        ? answer({ access_token: 't' })
        : answer({ id: '42', username: 'anna', acct: 'anna', display_name: 'Anna' })
    );
    const channel = await provider.authenticate({ code: 'c', codeVerifier: 'v' }, client);
    expect(channel).toMatchObject({
      id: '42@fosstodon.org',
      username: 'anna@fosstodon.org',
      accessToken: 't',
    });
    expect(mastodonUrlOf('42@fosstodon.org')).toBe('https://fosstodon.org');
    expect(mastodonUrlOf('42')).toBe('https://mastodon.social');
  });

  it('refuses an account id that could name another server', async () => {
    guarded.mockImplementation(async (url: string) =>
      url.endsWith('/oauth/token')
        ? answer({ access_token: 't' })
        : answer({ id: '1@mastodon.social', username: 'x' })
    );
    await expect(
      provider.authenticate({ code: 'c', codeVerifier: 'v' }, client)
    ).rejects.toThrow('whose account');
  });

  it('posts, replies and reads the numbers on the server of the channel', async () => {
    guarded.mockImplementation(async () =>
      answer({ id: '7', favourites_count: 1, reblogs_count: 0, replies_count: 0 })
    );
    const post = [{ id: 'p', message: 'Hello', settings: {} }] as any;
    const [sent] = await provider.post('42@fosstodon.org', 't', post);
    expect(sent.releaseURL).toBe('https://fosstodon.org/statuses/7');
    await provider.comment('42@fosstodon.org', '7', undefined, 't', post);
    await provider.postAnalytics('42@fosstodon.org', 't', '7', 7);
    expect(guarded.mock.calls.map(([url]) => url)).toEqual([
      'https://fosstodon.org/api/v1/statuses',
      'https://fosstodon.org/api/v1/statuses',
      'https://fosstodon.org/api/v1/statuses/7',
    ]);
    expect(plain).not.toHaveBeenCalled();
  });
});
