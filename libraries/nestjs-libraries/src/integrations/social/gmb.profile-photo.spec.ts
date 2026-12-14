jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));

import { GmbProvider } from './gmb.provider';

// Every Business Profile channel was added without a picture: the photo was
// asked of the Business Information API v1, which has no media resource, and
// its 404 left the picture empty. Media are listed by the v4 API.
describe('Business Profile channel picture', () => {
  const realFetch = global.fetch;
  const asked: string[] = [];
  const media = {
    mediaItems: [
      { mediaFormat: 'PHOTO', googleUrl: 'https://lh3.googleusercontent.com/cover', locationAssociation: { category: 'COVER' } },
      { mediaFormat: 'VIDEO', googleUrl: 'https://lh3.googleusercontent.com/video', locationAssociation: { category: 'PROFILE' } },
      { mediaFormat: 'PHOTO', googleUrl: 'https://lh3.googleusercontent.com/profile', locationAssociation: { category: 'PROFILE' } },
    ],
  };

  beforeEach(() => {
    asked.length = 0;
    global.fetch = jest.fn(async (url: string) => {
      asked.push(String(url));
      const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
      if (url === 'https://mybusiness.googleapis.com/v4/accounts/1/locations/2/media') return reply(200, media);
      if (String(url).startsWith('https://mybusinessbusinessinformation.googleapis.com/v1/locations/2?'))
        return reply(200, { name: 'locations/2', title: 'Corner Cafe' });
      return reply(404, { error: { code: 404 } });
    }) as any;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  it('is the location profile photo from the v4 media list', async () => {
    const info = await new GmbProvider().fetchPageInformation('token', {
      id: 'accounts/1/locations/2',
      accountName: 'accounts/1',
      locationName: 'locations/2',
    });
    expect(info.picture).toBe('https://lh3.googleusercontent.com/profile');
    expect(asked).toContain('https://mybusiness.googleapis.com/v4/accounts/1/locations/2/media');
  });

  it('falls back to the first photo, and to none when Google refuses', async () => {
    const provider = new GmbProvider();
    media.mediaItems = media.mediaItems.filter((m) => m.locationAssociation.category !== 'PROFILE');
    expect(await provider.profilePhoto('token', 'accounts/1/locations/2')).toBe('https://lh3.googleusercontent.com/cover');
    expect(await provider.profilePhoto('token', 'accounts/9/locations/9')).toBe('');
  });
});

describe('Business Profile sign-in', () => {
  it('asks Google to let the customer choose the account', async () => {
    const { url } = await new GmbProvider().generateAuthUrl();
    expect(new URL(url).searchParams.get('prompt')).toBe('select_account consent');
  });
});
