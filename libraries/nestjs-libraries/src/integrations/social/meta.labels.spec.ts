jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('@gitroom/helpers/utils/timer', () => ({ timer: () => Promise.resolve() }));

import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { allProviders } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/all.providers.settings';
import { InstagramProvider } from './instagram.provider';
import { InstagramStandaloneProvider } from './instagram.standalone.provider';
import { FacebookProvider } from './facebook.provider';
import { ThreadsProvider } from './threads.provider';

// "AI info" and "Paid partnership". Meta refuses both on carousel children,
// takes the partnership label only with Facebook Login, and labels a Facebook
// post only as an edit after it is published. Both labels are the author's
// choice: a file that came from a model changes nothing.
type Call = { url: string; body: string };
const calls: Call[] = [];
const bodyOf = (body: unknown) =>
  body instanceof FormData
    ? new URLSearchParams([...body.entries()] as [string, string][]).toString()
    : String(body || '');

const answering = <T extends object>(provider: T, answer: (call: Call) => object) => {
  (provider as any).fetch = async (url: string, options?: RequestInit) => {
    const call = { url, body: bodyOf(options?.body) };
    calls.push(call);
    const answered = answer(call);
    return { json: async () => answered };
  };
  return provider;
};
const ready = () => ({
  id: 'id-1',
  post_id: '77',
  video_id: 'v1',
  upload_url: 'https://rupload.facebook.com/v1',
  status_code: 'FINISHED',
  status: { video_status: 'ready' },
  permalink: 'https://example.com/p/x',
});
const post = (settings: object, media: object[]) =>
  [{ id: 'p1', message: 'Hello', settings, media }] as any;
const picture = (n = 0, extra = {}) => ({ path: `https://cdn-dev.postra.pl/${n}.jpg`, ...extra });
const video = (extra = {}) => ({ path: 'https://cdn-dev.postra.pl/v.mp4', ...extra });

beforeEach(() => (calls.length = 0));

describe('Instagram', () => {
  const provider = answering(new InstagramProvider(), ready);
  (provider as any).toInstagramSafeMedia = async (media: unknown[]) => media;
  const publish = (settings: object, media: object[], host?: string) =>
    provider.post('178', 'token___user', post({ post_type: 'post', ...settings }, media), {} as any, host);
  const both = { made_with_ai: true, paid_partnership: true };

  it('a single picture carries both labels', async () => {
    await publish(both, [picture()]);
    expect(calls[0].url).toContain('&is_ai_generated=true&is_paid_partnership=true');
  });

  it('a carousel: on the container, never on its children', async () => {
    await publish(both, [picture(1), picture(2)]);
    const children = calls.filter((c) => c.url.includes('is_carousel_item=true'));
    const container = calls.find((c) => c.url.includes('media_type=CAROUSEL'))!;
    expect(children).toHaveLength(2);
    for (const child of children) expect(child.url).not.toMatch(/is_ai_generated|is_paid_partnership/);
    expect(container.url).toContain('&is_ai_generated=true&is_paid_partnership=true');
  });

  it('a story carries the AI label', async () => {
    await publish({ ...both, post_type: 'story' }, [picture()]);
    expect(calls[0].url).toContain('media_type=STORIES');
    expect(calls[0].url).toContain('&is_ai_generated=true');
  });

  it('without Facebook Login only the AI label is sent', async () => {
    await publish(both, [picture()], 'graph.instagram.com');
    expect(calls[0].url).toContain('&is_ai_generated=true');
    expect(calls[0].url).not.toContain('is_paid_partnership');
  });

  it('nothing ticked, nothing sent', async () => {
    await publish({ made_with_ai: false, paid_partnership: false }, [video({ aiGenerated: true })]);
    await publish({}, [video({ aiGenerated: true })]);
    await publish({}, [picture(1, { aiGenerated: true })]);
    expect(calls.map((c) => c.url).join(' ')).not.toMatch(/is_ai_generated|is_paid_partnership/);
  });

  it('says what to do when the account has no branded content', () => {
    expect(
      provider.handleErrors('{"error":{"message":"Creator is not eligible for branded content."}}', 400)
    ).toMatchObject({ type: 'bad-body', value: expect.stringContaining('branded content in the Instagram app') });
  });

  it('a channel without Facebook refuses the partnership label before publishing', async () => {
    const standalone = new InstagramStandaloneProvider();
    expect(await standalone.checkValidity([[picture()]], { paid_partnership: true })).toContain(
      'connected through Facebook'
    );
    expect(await standalone.checkValidity([[picture()]], { made_with_ai: true })).toBe(true);
  });
});

describe('Facebook', () => {
  const publish = (provider: FacebookProvider, settings: object, media: object[]) =>
    provider.post('page', 'token', post(settings, media));
  const label = () => calls.filter((c) => c.body.includes('is_ai_generated'));

  it('labels a published post with an edit', async () => {
    const provider = answering(new FacebookProvider(), () => ({ id: 'page_5', permalink_url: 'u' }));
    await publish(provider, { made_with_ai: true }, [picture()]);
    expect(label()).toEqual([
      { url: expect.stringMatching(/\/v\d+\.0\/page_5\?/), body: '{"is_ai_generated":true}' },
    ]);
    expect(calls.indexOf(label()[0])).toBe(calls.length - 1);
  });

  it('labels a video on its Page post, once it is processed', async () => {
    let checks = 0;
    const provider = answering(new FacebookProvider(), (call) =>
      call.url.includes('fields=status')
        ? { status: { video_status: ++checks < 3 ? 'processing' : 'ready' }, post_id: '77' }
        : { id: 'v1' }
    );
    const [result] = await publish(provider, { made_with_ai: true }, [video()]);
    expect(checks).toBe(3);
    expect(label()[0].url).toContain('/page_77?');
    expect(result.postId).toBe('v1');
  });

  it('puts the label on both kinds of story', async () => {
    const provider = answering(new FacebookProvider(), ready);
    await publish(provider, { post_type: 'story', made_with_ai: true }, [video(), picture()]);
    const urls = calls.map((c) => c.url);
    expect(urls.find((u) => u.includes('upload_phase=finish'))).toContain('&is_ai_generated=true');
    expect(urls.find((u) => u.includes('photo_stories'))).toContain('&is_ai_generated=true');
  });

  it.each([
    ['an error', () => { throw new Error('content editing not supported'); }],
    ['a 200 that says no', () => ({ success: false })],
  ])('a refused label never fails a post that is already live: %s', async (_, refuse) => {
    const provider = answering(new FacebookProvider(), (call) =>
      call.body.includes('is_ai_generated') ? refuse() : { id: 'page_5', permalink_url: 'u' }
    );
    (provider as any)._logger = { warn: jest.fn() };
    const [result] = await publish(provider, { made_with_ai: true }, []);
    expect(result).toMatchObject({ postId: 'page_5', status: 'success' });
    expect((provider as any)._logger.warn).toHaveBeenCalledTimes(1);
  });

  it('nothing ticked, nothing sent', async () => {
    const provider = answering(new FacebookProvider(), ready);
    await publish(provider, {}, [picture(1, { aiGenerated: true })]);
    await publish(provider, {}, [video({ aiGenerated: true })]);
    await publish(provider, { post_type: 'story' }, [video({ aiGenerated: true })]);
    expect(calls.map((c) => c.url).join(' ')).not.toContain('is_ai_generated');
    expect(label()).toHaveLength(0);
  });
});

describe('Threads', () => {
  const provider = answering(new ThreadsProvider(), () => ({ id: 't1', status: 'FINISHED', permalink: 'u' }));
  const publish = (settings: object, media: object[]) => provider.post('me', 'token', post(settings, media));
  const labelled = () => calls.filter((c) => /is_made_with_ai=true/.test(c.url + c.body));

  it.each([
    ['text', []],
    ['one picture', [picture()]],
  ])('%s', async (_, media) => {
    await publish({ made_with_ai: true }, media);
    expect(labelled()).toHaveLength(1);
  });

  it('a carousel: on the carousel only', async () => {
    await publish({ made_with_ai: true }, [picture(1), picture(2)]);
    expect(labelled()).toHaveLength(1);
    expect(labelled()[0].url).toContain('media_type=CAROUSEL');
  });

  it('nothing ticked, nothing sent', async () => {
    await publish({}, [picture()]);
    await publish({}, [video({ aiGenerated: true })]);
    expect(labelled()).toHaveLength(0);
  });
});

describe('settings', () => {
  it.each(['facebook', 'instagram', 'instagram-standalone', 'threads'])('%s keeps the AI label', async (name) => {
    const dto = allProviders().find((p: { name: string }) => p.name === name)!.value as any;
    const settings = plainToInstance(dto, { __type: name, post_type: 'post', made_with_ai: true }) as any;
    expect(await validate(settings, { whitelist: true })).toEqual([]);
    expect(settings.made_with_ai).toBe(true);
  });
});
