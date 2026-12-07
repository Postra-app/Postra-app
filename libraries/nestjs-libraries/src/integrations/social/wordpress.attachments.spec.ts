import { WordpressProvider } from './wordpress.provider';

// Pictures added to the post in the composer went nowhere: only the cover
// from the settings reached WordPress. Each one is now uploaded to the
// site's media library and follows the text, so the post does not depend on
// Postra's storage.
jest.mock('@gitroom/nestjs-libraries/media/fetch.media.buffer', () => ({
  fetchMediaBlob: async (path: string) =>
    new Blob([`bytes of ${path}`], { type: path.endsWith('.mp4') ? 'video/mp4' : 'image/png' }),
}));
const localReads: string[] = [];
jest.mock('@gitroom/helpers/utils/read.or.fetch', () => ({
  readOrFetch: async (path: string) => {
    localReads.push(path);
    // 1×1 PNG.
    return Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64'
    );
  },
}));
jest.mock('@gitroom/nestjs-libraries/dtos/webhooks/webhook.url.validator', () => ({
  assertSafeInstanceUrl: async (url: string) => url,
}));

// The post type is checked against the site's own types before anything is
// uploaded (wordpress.post-type.spec.ts); these tests are about the files.
beforeEach(() => {
  jest
    .spyOn(WordpressProvider.prototype, 'postTypes')
    .mockResolvedValue([{ id: 'posts', name: 'Posts' }] as any);
});
afterEach(() => jest.restoreAllMocks());

describe('WordPress attachments', () => {
  it('uploads each picture and video and puts them after the text', async () => {
    const provider = new WordpressProvider();
    const calls: { url: string; init: any }[] = [];
    let id = 10;
    (provider as any).fetch = async (url: string, init: any) => {
      calls.push({ url, init });
      if (url.endsWith('/wp/v2/media')) {
        id += 1;
        const name = init.headers['Content-Disposition'].match(/filename="(.+)"/)[1];
        return { json: async () => ({ id, source_url: `https://blog.example.com/uploads/${name}` }) };
      }
      return { json: async () => ({ id: 99, link: 'https://blog.example.com/hello' }) };
    };
    const token = Buffer.from(
      JSON.stringify({ domain: 'https://blog.example.com', username: 'u', password: 'p' })
    ).toString('base64');
    await provider.post('id', token, [
      {
        id: 'p-1',
        message: '<p>Hello</p>',
        settings: { title: 'Hello', type: 'posts' },
        media: [
          { type: 'image', path: 'https://cdn.postra.co.uk/a.png', alt: 'A "cat" & <dog>' },
          { type: 'video', path: 'https://cdn.postra.co.uk/c.mp4' },
        ],
      } as any,
    ], {} as any);
    expect(calls.map((c) => c.url)).toEqual([
      'https://blog.example.com/wp-json/wp/v2/media',
      'https://blog.example.com/wp-json/wp/v2/media',
      'https://blog.example.com/wp-json/wp/v2/posts',
    ]);
    expect(JSON.parse(calls[2].init.body).content).toBe(
      '<p>Hello</p>' +
        '<figure class="wp-block-image"><img src="https://blog.example.com/uploads/a.png" alt="A &quot;cat&quot; &amp; &lt;dog&gt;" class="wp-image-11"/></figure>' +
        '<figure class="wp-block-video"><video controls src="https://blog.example.com/uploads/c.mp4"></video></figure>'
    );
  });
});

// A publish that fails after the uploads left the pictures in the site's
// media library, and every retry added another copy. The uploads of a failed
// publish are deleted again (attachments cannot be trashed, so force=true).
describe('WordPress attachments when the post is refused', () => {
  it('deletes the files it uploaded and still reports the failure', async () => {
    const provider = new WordpressProvider();
    const calls: { url: string; init: any }[] = [];
    let id = 30;
    (provider as any).fetch = async (url: string, init: any) => {
      calls.push({ url, init });
      if (url.endsWith('/wp/v2/media')) {
        id += 1;
        return { json: async () => ({ id, source_url: `https://blog.example.com/uploads/${id}.png` }) };
      }
      if (url.includes('/wp/v2/media/')) {
        return { json: async () => ({ deleted: true }) };
      }
      throw Object.assign(new Error('rest_cannot_create'), { status: 403 });
    };
    const token = Buffer.from(
      JSON.stringify({ domain: 'https://blog.example.com', username: 'u', password: 'p' })
    ).toString('base64');
    await expect(
      provider.post('id', token, [
        {
          id: 'p-1',
          message: '<p>Hello</p>',
          settings: {
            title: 'Hello',
            type: 'posts',
            main_image: { id: 'm', path: 'https://cdn.postra.co.uk/cover.png' },
          },
          media: [{ type: 'image', path: 'https://cdn.postra.co.uk/a.png' }],
        } as any,
      ], {} as any)
    ).rejects.toThrow('rest_cannot_create');
    const deletes = calls.filter((c) => c.init?.method === 'DELETE');
    expect(deletes.map((c) => c.url).sort()).toEqual([
      'https://blog.example.com/wp-json/wp/v2/media/31?force=true',
      'https://blog.example.com/wp-json/wp/v2/media/32?force=true',
    ]);
    expect(deletes[0].init.headers.Authorization).toBe(
      `Basic ${Buffer.from('u:p').toString('base64')}`
    );
  });

  // A lost answer or a 5xx can follow a post WordPress did create:
  // deleting the pictures would break the published post.
  for (const [what, failure] of [
    ['the connection drops', () => new TypeError('fetch failed')],
    ['WordPress answers 502', () => Object.assign(new Error('Bad gateway'), { status: 502 })],
  ] as const) {
    it(`keeps the uploads when ${what} after the post was sent`, async () => {
      const provider = new WordpressProvider();
      const methods: string[] = [];
      (provider as any).fetch = async (url: string, init: any) => {
        methods.push(init.method);
        if (url.endsWith('/wp/v2/media')) {
          return { json: async () => ({ id: 51, source_url: 'https://blog.example.com/uploads/a.png' }) };
        }
        throw failure();
      };
      const token = Buffer.from(
        JSON.stringify({ domain: 'https://blog.example.com', username: 'u', password: 'p' })
      ).toString('base64');
      await expect(
        provider.post('id', token, [
          {
            id: 'p-1',
            message: '<p>Hello</p>',
            settings: { title: 'Hello', type: 'posts' },
            media: [{ type: 'image', path: 'https://cdn.postra.co.uk/a.png' }],
          } as any,
        ], {} as any)
      ).rejects.toThrow();
      expect(methods).not.toContain('DELETE');
    });
  }

  it('deletes the first upload when the second one fails, before any post was sent', async () => {
    const provider = new WordpressProvider();
    const calls: { url: string; init: any }[] = [];
    let uploads = 0;
    (provider as any).fetch = async (url: string, init: any) => {
      calls.push({ url, init });
      if (url.endsWith('/wp/v2/media')) {
        uploads += 1;
        if (uploads === 2) throw new TypeError('fetch failed');
        return { json: async () => ({ id: 61, source_url: 'https://blog.example.com/uploads/a.png' }) };
      }
      return { json: async () => ({ deleted: true }) };
    };
    const token = Buffer.from(
      JSON.stringify({ domain: 'https://blog.example.com', username: 'u', password: 'p' })
    ).toString('base64');
    await expect(
      provider.post('id', token, [
        {
          id: 'p-1',
          message: '<p>Hello</p>',
          settings: { title: 'Hello', type: 'posts' },
          media: [
            { type: 'image', path: 'https://cdn.postra.co.uk/a.png' },
            { type: 'image', path: 'https://cdn.postra.co.uk/b.png' },
          ],
        } as any,
      ], {} as any)
    ).rejects.toThrow('fetch failed');
    expect(calls.filter((c) => c.init?.method === 'DELETE').map((c) => c.url)).toEqual([
      'https://blog.example.com/wp-json/wp/v2/media/61?force=true',
    ]);
    expect(calls.some((c) => c.url.endsWith('/wp/v2/posts'))).toBe(false);
  });

  it('keeps the uploads when the post is published', async () => {
    const provider = new WordpressProvider();
    const methods: string[] = [];
    (provider as any).fetch = async (url: string, init: any) => {
      methods.push(init.method);
      if (url.endsWith('/wp/v2/media')) {
        return { json: async () => ({ id: 41, source_url: 'https://blog.example.com/uploads/a.png' }) };
      }
      return { json: async () => ({ id: 99, link: 'https://blog.example.com/hello' }) };
    };
    const token = Buffer.from(
      JSON.stringify({ domain: 'https://blog.example.com', username: 'u', password: 'p' })
    ).toString('base64');
    await provider.post('id', token, [
      {
        id: 'p-1',
        message: '<p>Hello</p>',
        settings: { title: 'Hello', type: 'posts' },
        media: [{ type: 'image', path: 'https://cdn.postra.co.uk/a.png' }],
      } as any,
    ], {} as any);
    expect(methods).not.toContain('DELETE');
  });
});

// What publishing really hands the provider (PostsService.updateMedia): every
// attachment marked as an image, and with local storage `path` a file on
// this server, which the SSRF-guarded fetch refuses.
describe('WordPress attachments as publishing prepares them', () => {
  it('reads a local file from the uploads folder, and an MP4 marked as an image becomes a video block', async () => {
    const provider = new WordpressProvider();
    const calls: { url: string; init: any }[] = [];
    let id = 20;
    (provider as any).fetch = async (url: string, init: any) => {
      calls.push({ url, init });
      if (url.endsWith('/wp/v2/media')) {
        id += 1;
        const name = init.headers['Content-Disposition'].match(/filename="(.+)"/)[1];
        return {
          json: async () => ({
            id,
            source_url: `https://blog.example.com/uploads/${name}`,
            mime_type: init.headers['Content-Type'],
          }),
        };
      }
      return { json: async () => ({ id: 99, link: 'https://blog.example.com/hello' }) };
    };
    const token = Buffer.from(
      JSON.stringify({ domain: 'https://blog.example.com', username: 'u', password: 'p' })
    ).toString('base64');
    await provider.post('id', token, [
      {
        id: 'p-1',
        message: '<p>Hello</p>',
        settings: { title: 'Hello', type: 'posts' },
        media: [
          { type: 'image', path: '/uploads/2026/12/04/a.png', url: 'https://self.example/uploads/2026/12/04/a.png' },
          { type: 'image', path: 'https://cdn.postra.co.uk/c.mp4', url: 'https://cdn.postra.co.uk/c.mp4' },
        ],
      } as any,
    ], {} as any);
    expect(localReads).toEqual(['/uploads/2026/12/04/a.png']);
    expect(calls[0].init.headers['Content-Type']).toBe('image/png');
    expect(JSON.parse(calls[2].init.body).content).toBe(
      '<p>Hello</p>' +
        '<figure class="wp-block-image"><img src="https://blog.example.com/uploads/a.png" alt="" class="wp-image-21"/></figure>' +
        '<figure class="wp-block-video"><video controls src="https://blog.example.com/uploads/c.mp4"></video></figure>'
    );
  });
});
