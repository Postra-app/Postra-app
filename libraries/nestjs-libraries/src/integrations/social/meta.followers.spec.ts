import 'reflect-metadata';
import { FacebookProvider } from '@gitroom/nestjs-libraries/integrations/social/facebook.provider';
import { InstagramProvider } from '@gitroom/nestjs-libraries/integrations/social/instagram.provider';

// Followers on a Page and on an Instagram account. Both showed the new ones
// per day instead of how many there are: a Page with seven followers said 0,
// and an Instagram account below 100 followers had no card at all.
const answer = (body: (url: URL) => unknown) =>
  jest
    .spyOn(global, 'fetch')
    .mockImplementation(
      async (input) =>
        ({ json: async () => body(new URL(String(input))) } as Response)
    );

describe('followers of Meta channels', () => {
  afterEach(() => jest.restoreAllMocks());

  it('Facebook: shows the followers of the last day, not new ones or a sum', async () => {
    const days: Record<string, number[]> = {
      page_follows: [5, 6, 7],
      page_daily_follows: [0, 0, 0],
    };
    answer((url) => ({
      data: url.searchParams
        .get('metric')!
        .split(',')
        .filter((name) => days[name])
        .map((name) => ({
          name,
          values: days[name].map((value, i) => ({
            value,
            end_time: `2026-12-1${4 + i}T08:00:00+0000`,
          })),
        })),
    }));

    const metrics = await new FacebookProvider().analytics(
      'page-1',
      'token',
      7
    );

    expect(metrics.find((m) => m.label === 'Page followers')).toEqual({
      label: 'Page followers',
      summary: 7,
      percentageChange: 40,
      data: [
        { total: 5, date: '2026-12-13' },
        { total: 6, date: '2026-12-14' },
        { total: 7, date: '2026-12-15' },
      ],
    });
  });

  it.each(['graph.facebook.com', 'graph.instagram.com'])(
    'Instagram (%s): shows the followers of an account below 100',
    async (host) => {
      answer((url) => {
        expect(url.host).toBe(host);
        return url.searchParams.get('fields') === 'followers_count'
          ? { followers_count: 6, id: 'ig-1' }
          : { data: [] };
      });

      const metrics = await new InstagramProvider().analytics(
        'ig-1',
        'token___user',
        7,
        host
      );

      expect(metrics.find((m) => m.label === 'Followers')?.data).toEqual([
        { total: 6, date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
      ]);
    }
  );

  it('Instagram: the rest of the panel stays when the count cannot be read', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.get('fields')) throw new Error('socket hang up');
      return {
        json: async () => ({
          data: url.searchParams.get('metric')!.startsWith('follower_count')
            ? [
                {
                  name: 'follower_count',
                  values: [{ value: 3, end_time: '2026-12-14T08:00:00+0000' }],
                },
              ]
            : [],
        }),
      } as Response;
    });

    const metrics = await new InstagramProvider().analytics('ig-1', 'token', 7);

    expect(metrics.map((m) => m.label)).toEqual(['Follower Count']);
  });
});
