import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { WordpressProvider } from './wordpress.provider';
import { BadBody } from '../social.abstract';
import { WordpressDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/wordpress.dto';

jest.mock('@gitroom/nestjs-libraries/dtos/webhooks/webhook.url.validator', () => ({
  assertSafeInstanceUrl: async (url: string) => url,
}));

// The post type went straight into the address the provider posts to with
// the stored WordPress login: "settings" renamed the site, "posts/42"
// overwrote an existing post (upstream fca406193, 2d0607e36, e2e1e42f6).
const token = Buffer.from(
  JSON.stringify({ domain: 'https://blog.example.com', username: 'u', password: 'p' })
).toString('base64');

const site = (types: unknown) => {
  const provider = new WordpressProvider();
  const posted: string[] = [];
  (provider as any).fetch = async (url: string, init?: any) => {
    if (url.endsWith('/wp/v2/types')) return { json: async () => types };
    if (init?.method === 'POST') posted.push(url);
    return { json: async () => ({ id: 1, link: 'https://blog.example.com/p' }) };
  };
  return { provider, posted };
};
const TYPES = {
  post: { rest_base: 'posts', name: 'Posts' },
  page: { rest_base: 'pages', name: 'Pages' },
  attachment: { rest_base: 'media', name: 'Media' },
};
const send = (provider: WordpressProvider, type: string) =>
  provider.post('id', token, [{ id: 'p', message: '<p>x</p>', settings: { title: 'Hello', type }, media: [] } as any], {} as any);

describe('the WordPress post type', () => {
  it('the setting takes a post type name only', async () => {
    for (const ok of ['posts', 'pages', 'my-type', 'book_review']) {
      expect(await validate(plainToInstance(WordpressDto, { title: 'Hello', type: ok }))).toHaveLength(0);
    }
    for (const bad of ['posts/42', 'settings/../users', '../users', 'posts?x=1', '']) {
      const errors = await validate(plainToInstance(WordpressDto, { title: 'Hello', type: bad }));
      expect(errors.map((e) => e.property)).toContain('type');
    }
  });

  it("publishes to one of the site's own post types", async () => {
    const { provider, posted } = site(TYPES);
    await send(provider, 'pages');
    expect(posted).toEqual(['https://blog.example.com/wp-json/wp/v2/pages']);
  });

  it('⛔ a type the site does not list is refused before anything is posted', async () => {
    for (const type of ['settings', 'users', 'media']) {
      const { provider, posted } = site(TYPES);
      await expect(send(provider, type)).rejects.toBeInstanceOf(BadBody);
      expect(posted).toEqual([]);
    }
  });

  it('an error answer or null from /types is no list of types', async () => {
    for (const answer of [null, { code: 'rest_forbidden', message: 'x' }, []]) {
      const { provider } = site(answer);
      expect(await provider.postTypes(token)).toEqual([]);
    }
  });
});
