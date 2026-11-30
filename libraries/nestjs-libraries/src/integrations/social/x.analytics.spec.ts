// Shapes from the X API v2 reference: GET /2/users/:id/tweets pages with
// meta.next_token, and with tweet.fields=public_metrics each post carries its
// counts. GET /2/tweets takes at most 100 ids.
const pages: Array<{ data?: any[]; meta: { next_token?: string } }> = [];
const userTimeline = jest.fn();
const tweets = jest.fn();
jest.mock('twitter-api-v2', () => ({
  TwitterApi: class {
    v2 = { userTimeline, tweets };
  },
}));

import { XProvider } from './x.provider';

const post = (id: number) => ({
  id: String(id),
  text: 'x',
  public_metrics: {
    impression_count: 10,
    bookmark_count: 0,
    like_count: 1,
    quote_count: 0,
    reply_count: 0,
    retweet_count: 0,
  },
});
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => post(from + i));

const total = (result: Awaited<ReturnType<XProvider['analytics']>>, label: string) =>
  Number(result.find((r) => r.label === label)?.data.at(-1)?.total);

beforeEach(() => {
  pages.length = 0;
  userTimeline.mockReset().mockImplementation(async () => {
    const page = pages.shift() || { data: [], meta: {} };
    return { data: { data: page.data }, meta: page.meta };
  });
  // The lookup by ids refuses more than 100, like the API.
  tweets.mockReset().mockImplementation(async (ids: string[]) => {
    if (ids.length > 100) throw new Error('400 ids: too many');
    return { data: ids.map((id) => post(Number(id))) };
  });
});

describe('X channel analytics', () => {
  const provider = new XProvider();

  it('counts every post when a page holds fewer than 100 but more follow', async () => {
    // Replies and reposts are filtered out of a page, so it can be short.
    pages.push({ data: range(1, 60), meta: { next_token: 'p2' } });
    pages.push({ data: range(61, 70), meta: {} });
    const result = await provider.analytics('me', 'a:b', 30);
    expect(total(result, 'LIKE')).toBe(130);
    expect(total(result, 'IMPRESSION')).toBe(1300);
  });

  it('counts more than 100 posts (the ids lookup takes 100 at most)', async () => {
    pages.push({ data: range(1, 100), meta: { next_token: 'p2' } });
    pages.push({ data: range(101, 50), meta: {} });
    const result = await provider.analytics('me', 'a:b', 30);
    expect(total(result, 'LIKE')).toBe(150);
  });

  it('reads the metrics from the timeline, without a second paid read', async () => {
    pages.push({ data: range(1, 3), meta: {} });
    await provider.analytics('me', 'a:b', 30);
    expect(userTimeline.mock.calls[0][1]['tweet.fields']).toContain('public_metrics');
    expect(tweets).not.toHaveBeenCalled();
  });

  it('a period with no posts is empty, not an error', async () => {
    pages.push({ data: undefined, meta: {} });
    await expect(provider.analytics('me', 'a:b', 30)).resolves.toEqual([]);
  });

  it('short pages do not cut the period short', async () => {
    // 40 pages of 10: more pages than 3,200 / 100, far fewer posts.
    for (let i = 0; i < 40; i++) pages.push({ data: range(i * 10 + 1, 10), meta: { next_token: `p${i + 2}` } });
    pages.push({ data: range(401, 5), meta: {} });
    const result = await provider.analytics('me', 'a:b', 30);
    expect(total(result, 'LIKE')).toBe(405);
  });

  it('stops at the 3,200 posts X keeps, and when the token never runs out', async () => {
    for (let i = 0; i < 40; i++) pages.push({ data: range(i * 100 + 1, 100), meta: { next_token: `p${i + 2}` } });
    await provider.analytics('me', 'a:b', 30);
    expect(userTimeline).toHaveBeenCalledTimes(32);

    userTimeline.mockClear();
    pages.length = 0;
    for (let i = 0; i < 150; i++) pages.push({ data: [], meta: { next_token: `e${i}` } });
    await provider.analytics('me', 'a:b', 30);
    expect(userTimeline).toHaveBeenCalledTimes(100);
  });
});
