// A module, so its require() bindings do not collide with other specs.
export {};
import 'reflect-metadata';
import { DevToProvider } from './dev.to.provider';

// DEV (Forem) API v1: every request names the version in `accept`, or the
// deprecated v0 answers it. v1 takes an article's tags as one
// comma-separated string of at most 4, and organization_id as an integer
// (developers.forem.com/api/v1, "Publish article").

const V1 = 'application/vnd.forem.api-v1+json';

const publish = async (settings: Record<string, unknown>) => {
  const provider = new DevToProvider();
  const calls: { url: string; init: any }[] = [];
  (provider as any).fetch = async (url: string, init: any) => {
    calls.push({ url, init });
    return { json: async () => ({ id: 123, url: 'https://dev.to/postra/post-1' }) };
  };
  const result = await provider.post('user-1', 'key-1', [
    { id: 'p-1', message: '# Hello', settings } as any,
  ], {} as any);
  return { calls, result };
};

describe('Dev.to on the Forem API v1', () => {
  it('publishes with the v1 accept header and the key', async () => {
    const { calls, result } = await publish({ title: 'Hello', tags: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://dev.to/api/articles');
    expect(calls[0].init.headers.accept).toBe(V1);
    expect(calls[0].init.headers['api-key']).toBe('key-1');
    expect(result).toEqual([
      { id: 'p-1', status: 'completed', postId: '123', releaseURL: 'https://dev.to/postra/post-1' },
    ]);
  });

  it('sends the tags as one comma-separated string, at most 4', async () => {
    const { calls } = await publish({
      title: 'Hello',
      tags: ['javascript', 'webdev', 'tutorial', 'productivity', 'beginners'].map((label, i) => ({
        value: i,
        label,
      })),
    });
    const { article } = JSON.parse(calls[0].init.body);
    expect(article.tags).toBe('javascript,webdev,tutorial,productivity');
    expect(article.published).toBe(true);
  });

  it('sends the organisation as an integer, and nothing when there is none', async () => {
    const withOrg = await publish({ title: 'Hello', tags: [], organization: '42' });
    expect(JSON.parse(withOrg.calls[0].init.body).article.organization_id).toBe(42);
    const without = await publish({ title: 'Hello', tags: [] });
    expect(JSON.parse(without.calls[0].init.body).article).not.toHaveProperty('organization_id');
  });

  it('reads the account with the v1 header when connecting', async () => {
    const original = global.fetch;
    const seen: any[] = [];
    global.fetch = (async (url: string, init: any) => {
      seen.push({ url, init });
      return { json: async () => ({ id: 7, name: 'Postra', username: 'postra', profile_image: '' }) };
    }) as any;
    try {
      const code = Buffer.from(JSON.stringify({ apiKey: 'key-1' })).toString('base64');
      const account = await new DevToProvider().authenticate({ code, codeVerifier: '' });
      expect(seen[0].url).toBe('https://dev.to/api/users/me');
      expect(seen[0].init.headers.accept).toBe(V1);
      expect(account).toMatchObject({ id: 7, username: 'postra', accessToken: 'key-1' });
    } finally {
      global.fetch = original;
    }
  });
});
