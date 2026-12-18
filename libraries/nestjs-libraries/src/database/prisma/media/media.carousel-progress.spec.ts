jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));
const store = new Map<string, string>();
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    },
    del: async (key: string) => (store.delete(key) ? 1 : 0),
  },
}));

import { MediaService } from './media.service';

// A carousel takes a while: its text first, then a picture per slide. Studio
// showed one spinner for all of it; the steps let it show how far it is.
const service = (failSecond = false) => {
  const s = Object.create(MediaService.prototype) as any;
  s.assertStorage = jest.fn();
  s._subscriptionService = {
    checkCredits: async () => ({ credits: 10 }),
    useCredit: async (_org: unknown, _type: string, make: () => Promise<string>) => make(),
  };
  s._brandKitService = { getNormalized: async () => null };
  s.designBrief = async () => 'Three tips for a calmer morning';
  let made = 0;
  s._openAi = {
    generatePostCarousel: async () => ({
      imagePrompt: 'a calm kitchen at dawn',
      colors: {},
      slides: [{ imageVariation: 'kettle' }, { imageVariation: 'window' }, { imageVariation: 'cup' }],
    }),
    generateImage: async () => {
      made += 1;
      if (failSecond && made === 2) throw new Error('refused');
      return `https://images.example/${made}.png`;
    },
  };
  s.storage = { uploadSimple: async (url: string) => url.replace('images.example', 'cdn.example') };
  return s;
};

beforeEach(() => store.clear());

it('says when the text is being written and as each background is ready', async () => {
  const steps: unknown[] = [];
  const result = await service().makePostCarousel(
    { id: 'org1' },
    { prompt: 'x', platform: 'instagram-feed', slidesCount: 3 },
    (step: unknown) => steps.push(step)
  );
  expect(steps).toEqual([
    { step: 'slides' },
    { step: 'backgrounds', done: 0, total: 3 },
    { step: 'backgrounds', done: 1, total: 3 },
    { step: 'backgrounds', done: 2, total: 3 },
    { step: 'backgrounds', done: 3, total: 3 },
  ]);
  expect(result.slides).toHaveLength(3);
});

it('counts a background that failed as done, so the bar still reaches the end', async () => {
  const steps: any[] = [];
  await service(true).makePostCarousel(
    { id: 'org1' },
    { prompt: 'y', platform: 'instagram-feed', slidesCount: 3 },
    (step: unknown) => steps.push(step)
  );
  expect(steps.at(-1)).toEqual({ step: 'backgrounds', done: 3, total: 3 });
});
