jest.mock('@gitroom/helpers/utils/timer', () => ({ timer: async () => undefined }));
jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));

import { BadBody } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { META_GRAPH_API_VERSION } from '@gitroom/nestjs-libraries/integrations/social/meta.graph.version';
import {
  IG_BLOCKED,
  IG_CREATE_FAILED,
  InstagramProvider,
} from '@gitroom/nestjs-libraries/integrations/social/instagram.provider';

// Upstream ae0a642b0: Instagram answers media_publish with 2207051 ("action is
// blocked") and still publishes the container. The post was failed although
// it was live on Instagram.
describe('InstagramProvider.publishContainer', () => {
  const json = (body: unknown) => ({ json: async () => body }) as Response;
  const blocked = () => new BadBody('instagram', '{}', '{}', IG_BLOCKED);

  const provider = (answers: Record<string, () => unknown>) => {
    const p = new InstagramProvider();
    const calls: string[] = [];
    jest.spyOn(p, 'fetch').mockImplementation(async (url: string) => {
      calls.push(url);
      const key = Object.keys(answers).find((k) => url.includes(k));
      const answer = key ? answers[key]() : undefined;
      if (answer instanceof Error) throw answer;
      return json(answer);
    });
    return { p, calls };
  };

  const publish = (p: InstagramProvider) =>
    p.publishContainer('graph.facebook.com', 'ig-1', 'container-9', 'page-token', 'user-token', 'Hello Bristol');

  it('returns the media Instagram created when it published despite the error', async () => {
    const { p, calls } = provider({
      media_publish: () => blocked(),
      'container-9?fields=status_code': () => ({ status_code: 'PUBLISHED' }),
      'ig-1/media?fields=id,caption': () => ({ data: [{ id: 'media-42', caption: 'Hello Bristol' }] }),
    });

    await expect(publish(p)).resolves.toBe('media-42');
    expect(calls.filter((u) => u.includes('user-token'))).toHaveLength(2);
    // The app's Graph version, not an expired one.
    expect(calls.every((u) => u.includes(`/${META_GRAPH_API_VERSION}/`))).toBe(true);
  });

  it('takes the media with this caption, not a post published in between', async () => {
    const { p } = provider({
      media_publish: () => blocked(),
      'container-9?fields=status_code': () => ({ status_code: 'PUBLISHED' }),
      'ig-1/media?fields=id,caption': () => ({
        data: [
          { id: 'someone-else', caption: 'Posted from the phone' },
          { id: 'media-42', caption: ' Hello Bristol ' },
        ],
      }),
    });
    await expect(publish(p)).resolves.toBe('media-42');
  });

  it('keeps the error when no media, or more than one, has the caption', async () => {
    for (const data of [
      [{ id: 'x', caption: 'Something else' }],
      [{ id: 'a', caption: 'Hello Bristol' }, { id: 'b', caption: 'Hello Bristol' }],
    ]) {
      const { p } = provider({
        media_publish: () => blocked(),
        'container-9?fields=status_code': () => ({ status_code: 'PUBLISHED' }),
        'ig-1/media?fields=id,caption': () => ({ data }),
      });
      await expect(publish(p)).rejects.toThrow(IG_BLOCKED);
    }
  });

  it('keeps the error when the container was not published', async () => {
    const { p, calls } = provider({
      media_publish: () => blocked(),
      'container-9?fields=status_code': () => ({ status_code: 'FINISHED' }),
    });

    await expect(publish(p)).rejects.toThrow(IG_BLOCKED);
    expect(calls.some((u) => u.includes('/media?fields=id'))).toBe(false);
  });

  it('keeps the error when the status check itself fails', async () => {
    const { p } = provider({
      media_publish: () => blocked(),
      'container-9?fields=status_code': () => new Error('socket hang up'),
    });

    await expect(publish(p)).rejects.toThrow(IG_BLOCKED);
  });

  it('does not ask Instagram about any other error', async () => {
    const { p, calls } = provider({
      media_publish: () => new BadBody('instagram', '{}', '{}', 'Media ID is not available'),
    });

    await expect(publish(p)).rejects.toThrow('Media ID is not available');
    expect(calls).toHaveLength(1);
  });

  it('publishes as before when Instagram accepts', async () => {
    const { p } = provider({ media_publish: () => ({ id: 'media-1' }) });
    await expect(publish(p)).resolves.toBe('media-1');
  });

  it('maps 2207051 to the message publishContainer looks for', () => {
    expect(
      new InstagramProvider().handleErrors(
        JSON.stringify({ error: { code: 4, error_subcode: 2207051 } }),
        400
      )
    ).toEqual({ type: 'bad-body', value: IG_BLOCKED });
  });
});

// Upstream fa8c47c88: 2207032 ("Create media fail, please try to re-create
// media") failed the post on the first answer, and media_publish can answer
// with it although the post is live.
describe('InstagramProvider and a 2207032 answer', () => {
  const createFailed = () => new BadBody('instagram', '{}', '{}', IG_CREATE_FAILED);
  const post = (settings: object, media: string[]) =>
    [{ id: 'p1', message: 'Hello Bristol', settings, media: media.map((path) => ({ path })) }] as any;

  const provider = (answer: (url: string) => unknown) => {
    const p = new InstagramProvider();
    const calls: string[] = [];
    jest.spyOn(p as any, 'toInstagramSafeMedia').mockImplementation(async (m) => m);
    jest.spyOn(p, 'fetch').mockImplementation(async (url: string) => {
      calls.push(url);
      const body = answer(url);
      if (body instanceof Error) throw body;
      return { json: async () => body } as Response;
    });
    return { p, calls };
  };
  const created = (calls: string[]) => calls.filter((u) => u.includes('/ig-1/media?') && !u.includes('fields='));
  const published = (calls: string[]) => calls.filter((u) => u.includes('media_publish'));

  it('creates the container again and publishes once', async () => {
    let tries = 0;
    const { p, calls } = provider((url) => {
      if (url.includes('media_publish')) return { id: 'media-1' };
      if (url.includes('fields=status_code')) return { status_code: 'FINISHED' };
      if (url.includes('fields=permalink')) return { permalink: 'https://www.instagram.com/p/x/' };
      return ++tries < 3 ? createFailed() : { id: 'container-3' };
    });
    const [result] = await p.post('ig-1', 'page___user', post({ post_type: 'post' }, ['https://cdn/a.jpg']), {} as any);
    expect(result.postId).toBe('media-1');
    expect(created(calls)).toHaveLength(3);
    expect(published(calls)).toHaveLength(1);
    expect(published(calls)[0]).toContain('creation_id=container-3');
  });

  it('gives up after three tries, with the same message as before', async () => {
    const { p, calls } = provider(() => createFailed());
    await expect(
      p.post('ig-1', 'page___user', post({ post_type: 'post' }, ['https://cdn/a.jpg']), {} as any)
    ).rejects.toThrow(IG_CREATE_FAILED);
    expect(created(calls)).toHaveLength(3);
  });

  it('does not create again after any other refusal', async () => {
    const { p, calls } = provider(() => new BadBody('instagram', '{}', '{}', 'Media expired, please upload again'));
    await expect(
      p.post('ig-1', 'page___user', post({ post_type: 'post' }, ['https://cdn/a.jpg']), {} as any)
    ).rejects.toThrow('Media expired');
    expect(created(calls)).toHaveLength(1);
  });

  it('takes a post Instagram published despite the answer, without sending it again', async () => {
    const { p, calls } = provider((url) => {
      if (url.includes('media_publish')) return createFailed();
      if (url.includes('fields=status_code')) return { status_code: 'PUBLISHED' };
      if (url.includes('fields=id,caption')) return { data: [{ id: 'media-42', caption: 'Hello Bristol' }] };
      return {};
    });
    await expect(
      p.publishContainer('graph.facebook.com', 'ig-1', 'container-9', 'page', 'user', 'Hello Bristol')
    ).resolves.toBe('media-42');
    expect(published(calls)).toHaveLength(1);
  });

  it.each([
    ['PUBLISHED', true],
    ['FINISHED', false],
  ])('a story whose container is %s: counted as published %s', async (status, live) => {
    let publishing = false;
    const { p, calls } = provider((url) => {
      if (url.includes('media_publish')) {
        publishing = true;
        return createFailed();
      }
      if (url.includes('fields=status_code')) return { status_code: publishing ? status : 'FINISHED' };
      if (url.includes('fields=permalink')) return new Error('no such media');
      return { id: 'container-s' };
    });
    const run = p.post('ig-1', 'page___user', post({ post_type: 'story' }, ['https://cdn/a.jpg']), { profile: 'shop' } as any);
    if (live) {
      await expect(run).resolves.toEqual([
        { id: 'p1', postId: 'container-s', releaseURL: 'https://www.instagram.com/shop', status: 'success' },
      ]);
    } else {
      await expect(run).rejects.toThrow(IG_CREATE_FAILED);
    }
    expect(published(calls)).toHaveLength(1);
  });
});
