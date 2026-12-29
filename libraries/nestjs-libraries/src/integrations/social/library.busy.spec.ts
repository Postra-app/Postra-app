let ctx: any;
jest.mock('@temporalio/activity', () => ({
  ...jest.requireActual('@temporalio/activity'),
  Context: {
    current: () => {
      if (!ctx) throw new Error('not in an activity');
      return ctx;
    },
  },
}));
const bot = { sendMessage: jest.fn(), sendPhoto: jest.fn() };
jest.mock('node-telegram-bot-api', () => ({
  ...jest.requireActual('node-telegram-bot-api'),
  Api: jest.fn().mockImplementation(() => bot),
}));
const insertVideo = jest.fn();
const insertComment = jest.fn();
jest.mock('googleapis', () => ({
  ...jest.requireActual('googleapis'),
  google: {
    ...jest.requireActual('googleapis').google,
    youtube: () => ({
      videos: { insert: insertVideo },
      commentThreads: { insert: insertComment },
    }),
  },
}));
jest.mock('@gitroom/nestjs-libraries/media/fetch.media.buffer', () => ({
  ...jest.requireActual('@gitroom/nestjs-libraries/media/fetch.media.buffer'),
  fetchMediaStream: jest.fn(async () => 'stream'),
}));

import { TelegramApiError } from 'node-telegram-bot-api';
import { BlueskyProvider } from './bluesky.provider';
import { TelegramProvider } from './telegram.provider';
import { YoutubeProvider } from './youtube.provider';

// These channels publish through the platform's own library, not this.fetch,
// so a minute of 429 or 503 failed the post on the first answer.
const failure = (fields: object) => Object.assign(new Error('try later'), fields);
const item = (media: any[] = []) =>
  [{ id: 'row-1', message: '<p>Open today</p>', settings: { title: 'Open', type: 'public' }, media }] as any;

const agentPost = jest.fn();
const channels = {
  Telegram: {
    platform: bot.sendMessage,
    error: (status: number) => new TelegramApiError(status, 'try later'),
    post: () => new TelegramProvider().post('PostraAPP', '-100', item()),
    comment: () => new TelegramProvider().comment('PostraAPP', '7', undefined, '-100', item(), {} as any),
  },
  Bluesky: {
    platform: agentPost,
    error: (status: number) => failure({ status }),
    ...(() => {
      const provider = () => {
        const p = new BlueskyProvider() as any;
        p.getAgent = async () => ({
          post: agentPost,
          getPostThread: async () => ({ data: { thread: { post: { cid: 'cid' } } } }),
        });
        return p;
      };
      return {
        post: () => provider().post('did', 'token', item(), {}),
        comment: () => provider().comment('did', 'at://1', undefined, 'token', item(), {}),
      };
    })(),
  },
  'YouTube video': {
    platform: insertVideo,
    error: (status: number) => failure({ status, code: String(status) }),
    post: () => new YoutubeProvider().post('id', 'token', item([{ path: 'https://cdn.test/a.mp4' }]), {} as any),
  },
  'YouTube comment': {
    platform: insertComment,
    error: (status: number) => failure({ status, code: String(status) }),
    post: () => new YoutubeProvider().comment('id', 'video', undefined, 'token', item(), {} as any),
  },
} as Record<string, { platform: jest.Mock; error: (s: number) => Error; post: () => Promise<any>; comment?: () => Promise<any> }>;

const sends = Object.entries(channels).flatMap(([name, c]) => [
  [name, c.platform, c.error, c.post] as const,
  ...(c.comment ? [[`${name} comment`, c.platform, c.error, c.comment] as const] : []),
]);

beforeEach(() => {
  jest.clearAllMocks();
  ctx = {};
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe.each(sends)('%s', (_name, platform, error, send) => {
  it.each([429, 503])('may run again after a %s', async (status) => {
    platform.mockRejectedValue(error(status));
    await expect(send()).rejects.toMatchObject({ type: 'platform_busy', nonRetryable: false });
  });

  it.each([
    ['a refusal', () => error(400)],
    ['a gateway timeout: it may be out', () => error(504)],
    ['a lost connection: it may be out', () => failure({ code: 'ECONNRESET' })],
  ])('not after %s', async (_why, make) => {
    platform.mockRejectedValue(make());
    const err: any = await send().catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.type).not.toBe('platform_busy');
  });
});

it('Telegram: not once the photo is out and only the long text was refused', async () => {
  const provider = new TelegramProvider() as any;
  provider.resolveMedia = async (m: any) => m;
  bot.sendPhoto.mockResolvedValue({ message_id: 7 });
  bot.sendMessage.mockRejectedValue(channels.Telegram.error(429));
  const [long] = item([{ path: 'https://cdn.test/a.jpg' }]);
  const err: any = await provider
    .post('PostraAPP', '-100', [{ ...long, message: `<p>${'a'.repeat(1100)}</p>` }])
    .catch((e: any) => e);
  expect(bot.sendPhoto).toHaveBeenCalledTimes(1);
  expect(err).toBeInstanceOf(Error);
  expect(err.type).not.toBe('platform_busy');
});
