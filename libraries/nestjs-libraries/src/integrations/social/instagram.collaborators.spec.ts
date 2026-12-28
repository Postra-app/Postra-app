jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('@gitroom/helpers/utils/timer', () => ({ timer: () => Promise.resolve() }));

import { InstagramProvider } from './instagram.provider';
import { RefreshToken } from '../social.abstract';

// Collaborators on an Instagram post (upstream a9aced7d, 0a8c28fb, 1de15370):
// Meta refuses them on carousel children ("param collaborators is not
// allowed"), wants them URL-encoded, and rejects a leading @ (2207018).
describe('Instagram collaborators', () => {
  const urls: string[] = [];
  const provider = new InstagramProvider();
  (provider as any).toInstagramSafeMedia = async (media: unknown[]) => media;
  (provider as any).fetch = async (url: string) => {
    urls.push(url);
    return { json: async () => ({ id: `id-${urls.length}`, status_code: 'FINISHED', permalink: 'https://instagram.com/p/x' }) };
  };
  beforeEach(() => (urls.length = 0));

  const post = (images: number) => [
    {
      id: 'p1',
      message: 'Hello',
      settings: { post_type: 'post', collaborators: [{ label: '@alice' }, { label: 'bob' }] },
      media: Array.from({ length: images }, (_, i) => ({ path: `https://cdn-dev.postra.pl/${i}.jpg` })),
    },
  ] as any;

  const encoded = encodeURIComponent(JSON.stringify(['alice', 'bob']));

  it('a carousel: on the container, not on the children', async () => {
    await provider.post('17841400000000001', 'token___user', post(2), {} as any);
    const children = urls.filter((u) => u.includes('is_carousel_item=true'));
    const container = urls.find((u) => u.includes('media_type=CAROUSEL'))!;
    expect(children).toHaveLength(2);
    for (const child of children) expect(child).not.toContain('collaborators');
    expect(container).toContain(`&collaborators=${encoded}`);
  });

  it('a single picture: on the item, encoded, without the @', async () => {
    await provider.post('17841400000000001', 'token___user', post(1), {} as any);
    expect(urls[0]).toContain(`&collaborators=${encoded}`);
    expect(urls.join(' ')).not.toContain('%40alice');
  });
});

describe('Instagram: several Stories in one post', () => {
  const provider = new InstagramProvider();
  const story = [
    {
      id: 'p1',
      message: '',
      settings: { post_type: 'story' },
      media: [1, 2, 3].map((n) => ({ path: `https://cdn.example.com/${n}.jpg` })),
    },
  ] as any;
  let containers = 0;
  let refusedFrom = Infinity;
  const published: string[] = [];
  (provider as any).fetch = async (url: string) => {
    if (url.includes('/media_publish')) {
      if (published.length >= refusedFrom) {
        throw new RefreshToken('instagram', '{}', '', 'Please reconnect');
      }
      published.push(new URL(url).searchParams.get('creation_id')!);
      return { json: async () => ({ id: `story-${published.length}` }) };
    }
    const id = /\/media\?/.test(url) ? `c${++containers}` : 'x';
    return { json: async () => ({ id, status_code: 'FINISHED', permalink: 'https://instagram.com/s/x' }) };
  };
  beforeEach(() => {
    containers = 0;
    refusedFrom = Infinity;
    published.length = 0;
  });

  it('each file goes out as its own Story, in order', async () => {
    const [sent] = await provider.post('178', 'token___user', story, {} as any);
    expect(published).toEqual(['c1', 'c2', 'c3']);
    expect(sent.postId).toBe('story-3');
  });

  // An expired token reconnects the channel and runs the whole post again.
  it('once one is live, a refusal never runs the post again', async () => {
    refusedFrom = 1;
    await expect(
      provider.post('178', 'token___user', story, {} as any)
    ).rejects.toMatchObject({
      type: 'bad_body',
      message: expect.stringContaining('1 of 3 Stories were published'),
    });
  });

  it('a refusal of the first one is passed on as it is', async () => {
    refusedFrom = 0;
    await expect(
      provider.post('178', 'token___user', story, {} as any)
    ).rejects.toMatchObject({ type: 'refresh_token' });
  });

  it('refuses a fourth collaborator before the post is scheduled, except on a Story', async () => {
    const collaborators = ['a', 'b', 'c', 'd'].map((label) => ({ label }));
    const media = [[{ path: 'https://cdn.example.com/1.jpg' }]] as any;
    expect(await provider.checkValidity(media, { post_type: 'post', collaborators })).toBe(
      'Instagram allows up to 3 collaborators on one post'
    );
    expect(await provider.checkValidity(media, { post_type: 'post', collaborators: collaborators.slice(1) })).toBe(true);
    expect(await provider.checkValidity(media, { post_type: 'story', collaborators })).toBe(true);
  });
});
