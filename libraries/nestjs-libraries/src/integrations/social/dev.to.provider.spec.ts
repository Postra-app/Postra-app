// A module, so its require() bindings do not collide with other specs.
export {};
import 'reflect-metadata';
import { DevToProvider, markdownParagraphs } from './dev.to.provider';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';

// DEV (Forem) API v1: every request names the version in `accept`, or the
// deprecated v0 answers it. organization_id is an integer
// (developers.forem.com/api/v1, "Publish article"). The tags go as an array
// of at most 4: the documentation shows one comma-separated string, but the
// server permits only an array and drops a string without an error, so the
// article came out with no tags.

const V1 = 'application/vnd.forem.api-v1+json';

const publish = async (settings: Record<string, unknown>, message = '# Hello') => {
  const provider = new DevToProvider();
  const calls: { url: string; init: any }[] = [];
  (provider as any).fetch = async (url: string, init: any) => {
    calls.push({ url, init });
    return { json: async () => ({ id: 123, url: 'https://dev.to/postra/post-1' }) };
  };
  const result = await provider.post('user-1', 'key-1', [
    { id: 'p-1', message, settings } as any,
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

  it('sends the tags as an array, at most 4', async () => {
    const { calls } = await publish({
      title: 'Hello',
      tags: ['javascript', 'webdev', 'tutorial', 'productivity', 'beginners'].map((label, i) => ({
        value: i,
        label,
      })),
    });
    const { article } = JSON.parse(calls[0].init.body);
    expect(article.tags).toEqual(['javascript', 'webdev', 'tutorial', 'productivity']);
    expect(article.published).toBe(true);
  });

  // A post's paragraphs arrive one per line. Markdown reads lines that follow
  // each other as one paragraph, so the article needs a blank line between
  // them; list items stay together and a code block is left as written.
  it('puts a blank line between paragraphs, not inside a list or a code block', () => {
    expect(markdownParagraphs('One\nTwo\n- a\n- b\nThree\n')).toBe('One\n\nTwo\n\n- a\n- b\n\nThree');
    expect(markdownParagraphs('Text\n```js\nconst a = 1;\n\nconst b = 2;\n```\nAfter')).toBe(
      'Text\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter'
    );
    expect(markdownParagraphs('# Title\nBody\n\n\nMore')).toBe('# Title\n\nBody\n\nMore');
  });

  it('publishes a post written as HTML as readable markdown', async () => {
    const html =
      '<p>First paragraph.</p><p>Second paragraph.</p><ul><li>one</li><li><p>two</p></li></ul><p>Last line.</p>';
    const { calls } = await publish({ title: 'Hello', tags: [] }, stripHtmlValidation('markdown', html));
    expect(JSON.parse(calls[0].init.body).article.body_markdown).toBe(
      'First paragraph.\n\nSecond paragraph.\n\n- one\n- two\n\nLast line.'
    );
  });

  it('sends the organisation as an integer, and nothing when there is none', async () => {
    const withOrg = await publish({ title: 'Hello', tags: [], organization: '42' });
    expect(JSON.parse(withOrg.calls[0].init.body).article.organization_id).toBe(42);
    const without = await publish({ title: 'Hello', tags: [] });
    expect(JSON.parse(without.calls[0].init.body).article).not.toHaveProperty('organization_id');
  });

  // Everything the composer's settings offer: title, canonical link, cover
  // picture, organisation and tags.
  it('sends every setting the composer offers', async () => {
    const { calls } = await publish(
      {
        title: 'How we schedule posts',
        canonical: 'https://example.com/blog/schedule',
        main_image: { id: 'm-1', path: 'https://cdn.example.com/cover.png' },
        organization: '42',
        tags: [{ value: 6, label: 'webdev' }],
      },
      'Body'
    );
    expect(JSON.parse(calls[0].init.body).article).toEqual({
      title: 'How we schedule posts',
      body_markdown: 'Body',
      published: true,
      main_image: 'https://cdn.example.com/cover.png',
      tags: ['webdev'],
      organization_id: 42,
      canonical_url: 'https://example.com/blog/schedule',
    });
  });

  it('leaves out the cover picture and the canonical link when there are none', async () => {
    const { calls } = await publish({ title: 'Hello', tags: [] });
    const { article } = JSON.parse(calls[0].init.body);
    expect(article).not.toHaveProperty('main_image');
    expect(article).not.toHaveProperty('canonical_url');
  });

  // One article per publish: the composer offers no further parts
  // (devto.provider.tsx, comments: false), and none is sent.
  it('publishes one article, whatever follows the first part', async () => {
    const provider = new DevToProvider();
    const calls: any[] = [];
    (provider as any).fetch = async (url: string, init: any) => {
      calls.push({ url, init });
      return { json: async () => ({ id: 123, url: 'https://dev.to/postra/post-1' }) };
    };
    const result = await provider.post(
      'user-1',
      'key-1',
      [
        { id: 'p-1', message: 'Article', settings: { title: 'Hello', tags: [] } },
        { id: 'p-2', message: 'A second part', settings: {} },
      ] as any,
      {} as any
    );
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].init.body).article.body_markdown).toBe('Article');
    expect(result.map((r) => r.id)).toEqual(['p-1']);
    expect((provider as any).comment).toBeUndefined();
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

// Pictures added to the post in the composer went nowhere: only the cover
// from the settings reached DEV. They now follow the text, in order; DEV has
// no video upload, so a video goes as a link.
describe('Dev.to attachments', () => {
  it('puts the pictures in the article and links a video', async () => {
    const provider = new DevToProvider();
    const calls: { url: string; init: any }[] = [];
    (provider as any).fetch = async (url: string, init: any) => {
      calls.push({ url, init });
      return { json: async () => ({ id: 1, url: 'https://dev.to/postra/a' }) };
    };
    await provider.post('user-1', 'key-1', [
      {
        id: 'p-1',
        message: 'Hello',
        settings: { title: 'Hi', tags: [] },
        media: [
          { type: 'image', path: 'https://cdn.postra.co.uk/a.png', alt: 'A [cat]' },
          { type: 'image', path: 'https://cdn.postra.co.uk/b.jpg' },
          { type: 'video', path: 'https://cdn.postra.co.uk/c.mp4' },
        ],
      } as any,
    ], {} as any);
    const { article } = JSON.parse(calls[0].init.body);
    expect(article.body_markdown).toBe(
      'Hello\n\n![A \\[cat\\]](https://cdn.postra.co.uk/a.png)\n\n![](https://cdn.postra.co.uk/b.jpg)\n\n[Video](https://cdn.postra.co.uk/c.mp4)'
    );
  });
});

// What publishing really hands the provider (PostsService.updateMedia): every
// attachment marked as an image, and with local storage `path` a file on
// this server and the public address in `url`.
describe('Dev.to attachments as publishing prepares them', () => {
  it('links the public address, and an MP4 marked as an image goes as a video link', async () => {
    const provider = new DevToProvider();
    const calls: { url: string; init: any }[] = [];
    (provider as any).fetch = async (url: string, init: any) => {
      calls.push({ url, init });
      return { json: async () => ({ id: 1, url: 'https://dev.to/postra/a' }) };
    };
    await provider.post('user-1', 'key-1', [
      {
        id: 'p-1',
        message: 'Hello',
        settings: { title: 'Hi', tags: [] },
        media: [
          { type: 'image', path: '/uploads/2026/12/04/a.png', url: 'https://self.example/uploads/2026/12/04/a.png' },
          { type: 'image', path: 'https://cdn.postra.co.uk/c.mp4', url: 'https://cdn.postra.co.uk/c.mp4' },
        ],
      } as any,
    ], {} as any);
    const { article } = JSON.parse(calls[0].init.body);
    expect(article.body_markdown).toBe(
      'Hello\n\n![](https://self.example/uploads/2026/12/04/a.png)\n\n[Video](https://cdn.postra.co.uk/c.mp4)'
    );
  });
});
