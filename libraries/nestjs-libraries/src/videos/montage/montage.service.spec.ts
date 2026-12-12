jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));
const store = new Map<string, string>();
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string, ...rest: unknown[]) => {
      if (rest.includes('NX') && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    incr: async (key: string) => {
      const next = Number(store.get(key) || 0) + 1;
      store.set(key, String(next));
      return next;
    },
    decr: async (key: string) => {
      const next = Number(store.get(key) || 0) - 1;
      store.set(key, String(next));
      return next;
    },
    expire: async () => 1,
    eval: async (_script: string, _keys: number, key: string, value: string) =>
      store.get(key) === value ? (store.delete(key), 1) : 0,
  },
}));
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({ uploadFile: jest.fn() }) },
}));
const runTool = jest.fn();
const runFfmpeg = jest.fn();
jest.mock('@gitroom/nestjs-libraries/videos/ffmpeg.run', () => ({
  runTool: (...args: unknown[]) => runTool(...args),
  runFfmpeg: (...args: unknown[]) => runFfmpeg(...args),
}));

import { MONTAGE_BUSY, VideoMontageService } from './montage.service';
import { MONTAGE_LIMITS } from './montage.plan';

// One workspace's clips, and one clip that belongs to another workspace.
const library: Record<string, Record<string, any>> = {
  ours: {
    v1: { id: 'v1', path: 'https://cdn.example/v1.mp4', type: 'video', deletedAt: null, aiGenerated: false },
    v2: { id: 'v2', path: 'https://cdn.example/v2.mp4', type: 'video', deletedAt: null, aiGenerated: true },
    gone: { id: 'gone', path: 'https://cdn.example/gone.mp4', type: 'video', deletedAt: new Date() },
    photo: { id: 'photo', path: 'https://cdn.example/p.png', type: 'image', deletedAt: null },
  },
  theirs: {
    secret: { id: 'secret', path: 'https://cdn.example/secret.mp4', type: 'video', deletedAt: null },
  },
};

const PROBE = JSON.stringify({
  format: { duration: '8.0' },
  streams: [{ codec_type: 'video', width: 1080, height: 1920 }, { codec_type: 'audio' }],
});

const service = (kit: unknown = null) => {
  const media = {
    getMediaByIdOrg: jest.fn(async (org: string, id: string) => library[org]?.[id] ?? null),
    getMediaByPathOrg: jest.fn(
      async (org: string, path: string) =>
        Object.values(library[org] ?? {}).find((row) => row.path === path) ?? null
    ),
    assertStorage: jest.fn(),
    saveFile: jest.fn(),
  };
  const brandKit = { getNormalized: jest.fn(async () => kit) };
  const notifications = { inAppNotification: jest.fn() };
  const montage = new VideoMontageService(media as never, brandKit as never, notifications as never);
  // The encode itself is proved on the stack with a real ffmpeg; here it
  // never finishes, so the workspace stays busy until a test says otherwise.
  (montage as any).make = jest.fn(() => new Promise(() => undefined));
  return { montage, media, notifications };
};

const refusal = async (run: Promise<unknown>) => {
  try {
    await run;
  } catch (err) {
    return `${(err as { getStatus(): number }).getStatus()} ${(err as Error).message}`;
  }
  return 'no error';
};

describe('putting a video together from library clips', () => {
  beforeEach(() => {
    store.clear();
    runTool.mockReset().mockResolvedValue(PROBE);
    runFfmpeg.mockReset();
  });

  it('starts with clips of the workspace and answers at once with the length', async () => {
    const { montage } = service();
    const started = await montage.start('ours', {
      output: 'vertical',
      clips: [{ id: 'v1' }, { path: 'https://cdn.example/v2.mp4', start: 2, end: 5 }],
    });
    expect(started).toMatchObject({ status: 'started', seconds: 11, output: 'vertical' });
    expect(await montage.result('ours', started.id)).toEqual({ status: 'pending' });
    // Another workspace asking with the same id learns nothing.
    expect(await montage.result('theirs', started.id)).toEqual({ status: 'none' });
  });

  it("refuses another workspace's clip exactly like one that does not exist, before anything runs", async () => {
    const { montage } = service();
    const theirs = await refusal(montage.start('ours', { output: 'vertical', clips: [{ id: 'v1' }, { id: 'secret' }] }));
    const unknown = await refusal(montage.start('ours', { output: 'vertical', clips: [{ id: 'v1' }, { id: 'nothing' }] }));
    expect(theirs).toBe("404 Clip 2 is not in this workspace's media library. Use an id or address from the media library.");
    expect(unknown).toBe(theirs);
    expect(
      await refusal(montage.start('ours', { output: 'vertical', clips: [{ path: 'https://cdn.example/secret.mp4' }] }))
    ).toContain('404 Clip 1 is not in');
    expect(runTool).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it('refuses a deleted clip and a picture', async () => {
    const { montage } = service();
    expect(await refusal(montage.start('ours', { output: 'vertical', clips: [{ id: 'gone' }] }))).toContain('404 Clip 1');
    expect(await refusal(montage.start('ours', { output: 'vertical', clips: [{ id: 'photo' }] }))).toBe(
      '400 Clip 1 is a picture, not a video. Photos become a video in the video editor (Photos → video).'
    );
    expect(runTool).not.toHaveBeenCalled();
  });

  it('refuses a file that is not on our own storage', async () => {
    const { montage } = service();
    library.ours.away = { id: 'away', path: 'https://elsewhere.example/x.mp4', type: 'video', deletedAt: null };
    const env = process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY;
    process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY = 'https://cdn.example';
    try {
      expect(await refusal(montage.start('ours', { output: 'vertical', clips: [{ id: 'away' }] }))).toBe(
        '400 Clip 1 is not stored in the media library.'
      );
    } finally {
      if (env === undefined) delete process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY;
      else process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY = env;
      delete library.ours.away;
    }
  });

  it('makes one video at a time per workspace, and frees the workspace when it is done', async () => {
    const { montage, notifications } = service();
    let finish!: (media: { id: string }) => void;
    (montage as any).make = jest.fn(() => new Promise((resolve) => (finish = resolve)));
    const first = await montage.start('ours', { output: 'vertical', clips: [{ id: 'v1' }] });
    expect(await refusal(montage.start('ours', { output: 'vertical', clips: [{ id: 'v2' }] }))).toBe(`409 ${MONTAGE_BUSY}`);

    finish({ id: 'v1' });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(await montage.result('ours', first.id)).toMatchObject({ status: 'done', media: { id: 'v1' } });
    expect(notifications.inAppNotification).toHaveBeenCalledWith(
      'ours',
      'Your video is ready',
      'Your video is ready. It is in your media library.',
      false,
      false,
      'success',
      'media'
    );
    expect((await montage.start('ours', { output: 'vertical', clips: [{ id: 'v2' }] })).status).toBe('started');
  });

  it('tells the workspace in our words when the video fails, and frees it', async () => {
    const { montage, notifications } = service();
    (montage as any).make = jest.fn(() => Promise.reject(new Error('ffmpeg exit 1: secret path /tmp/x')));
    const started = await montage.start('ours', { output: 'vertical', clips: [{ id: 'v1' }] });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(await montage.result('ours', started.id)).toEqual({
      status: 'failed',
      message: 'Could not put the video together, please try again.',
    });
    expect(notifications.inAppNotification.mock.calls[0][2]).toBe('Could not put the video together, please try again.');
    expect((await montage.start('ours', { output: 'vertical', clips: [{ id: 'v1' }] })).status).toBe('started');
  });

  it('stops at the daily limit', async () => {
    const { montage } = service();
    store.set(`video-montage:day:ours:${new Date().toISOString().slice(0, 10)}`, String(MONTAGE_LIMITS.perDay));
    expect(await refusal(montage.start('ours', { output: 'vertical', clips: [{ id: 'v1' }] }))).toContain(
      `429 This workspace has put together ${MONTAGE_LIMITS.perDay} videos today`
    );
  });

  it('counts the day under the lock, so a request that read the count too early is still stopped', async () => {
    const day = `video-montage:day:ours:${new Date().toISOString().slice(0, 10)}`;
    store.set(day, String(MONTAGE_LIMITS.perDay - 1));
    // Another request takes the last place between this one's first look at
    // the count and its turn.
    const { ioRedis } = jest.requireMock('@gitroom/nestjs-libraries/redis/redis.service');
    const get = ioRedis.get;
    ioRedis.get = async (key: string) => {
      const seen = await get(key);
      if (key === day) store.set(day, String(MONTAGE_LIMITS.perDay));
      return seen;
    };
    try {
      expect(await refusal(service().montage.start('ours', { clips: [{ id: 'v1' }] }))).toContain('429 This workspace has put together');
    } finally {
      ioRedis.get = get;
    }
    // Not counted, and the workspace is free again.
    expect(store.get(day)).toBe(String(MONTAGE_LIMITS.perDay));
    expect([...store.keys()].filter((key) => key.includes(':lock:'))).toEqual([]);
  });

  it('asks for a logo or a line of text before promising an end card', async () => {
    expect(
      await refusal(service(null).montage.start('ours', { output: 'vertical', clips: [{ id: 'v1' }], endCard: {} }))
    ).toBe('400 An end card needs a logo in the Brand Kit or a line of text.');
    const withLogo = service({ logoPath: 'https://cdn.example/logo.png', colors: { primary: '#000000', secondary: '#111111', text: '#ffffff' } });
    expect((await withLogo.montage.start('ours', { output: 'vertical', clips: [{ id: 'v1' }], endCard: {} })).seconds).toBe(10.5);
  });

  it('asks ffprobe once about a clip used twice', async () => {
    const { montage } = service();
    await montage.start('ours', {
      output: 'vertical',
      clips: [{ id: 'v1', start: 0, end: 2 }, { id: 'v1', start: 4, end: 6 }],
    });
    expect(runTool).toHaveBeenCalledTimes(1);
  });
});
