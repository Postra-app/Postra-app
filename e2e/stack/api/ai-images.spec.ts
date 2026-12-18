import { APIRequestContext, expect, test } from '@playwright/test';
import Redis from 'ioredis';
import { readFileSync } from 'fs';
import { join } from 'path';
import { database, throwawayOrg } from '../helpers';

// An AI image end to end, on the fake OpenAI (its /v1/images answers like
// gpt-image): one credit per picture, the file in the media library marked as
// AI-made, a row in the usage log — and a prompt the safety filter refuses
// costs nothing and says why (P5 #8, #16).

const prisma = database();
test.afterAll(() => prisma.$disconnect());

const imagesLeft = async (api: APIRequestContext) =>
  (await (await api.get('/copilot/credits?type=ai_images')).json()).credits as number;

test('an AI image costs one credit, lands in the library as AI-made and is metered', async () => {
  const pro = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  try {
    const before = await imagesLeft(pro.api);
    const prompt = `A red bicycle against a white wall ${Date.now()}`;
    const res = await pro.api.post('/media/generate-image-with-prompt', { data: { prompt } });
    expect(res.status(), await res.text()).toBe(201);
    const { id, path } = await res.json();
    expect(path).toBeTruthy();

    expect(await imagesLeft(pro.api)).toBe(before - 1);
    const media = await prisma.media.findUniqueOrThrow({ where: { id } });
    expect(media.organizationId).toBe(pro.orgId);
    expect(media.aiGenerated).toBe(true);
    const usage = await prisma.aiUsage.findMany({
      where: { organizationId: pro.orgId, unit: 'images' },
    });
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ engine: 'media', inputAmount: 1 });
    // The prompt reached the fake (rewritten by the model first) — and this is
    // the counter the no-plan test below relies on to see nothing.
    const seen = await pro.api.get(`http://localhost:58090/__seen?text=${encodeURIComponent(prompt)}`);
    expect((await seen.json()).count).toBeGreaterThan(0);
  } finally {
    await pro.remove();
  }
});

test('a prompt the safety filter refuses: 422 with the reason, and the credit is kept', async () => {
  const pro = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  try {
    const before = await imagesLeft(pro.api);
    // /generate-image sends the prompt as typed (the -with-prompt route has the
    // model rewrite it first, which the fake answers with fixed text).
    const res = await pro.api.post('/media/generate-image', {
      data: { prompt: 'stack-refuse this one' },
    });
    expect(res.status()).toBe(422);
    expect((await res.json()).message).toContain('refused by the image safety filter');
    expect(await imagesLeft(pro.api)).toBe(before);
    expect(await prisma.media.count({ where: { organizationId: pro.orgId } })).toBe(0);
    expect(
      await prisma.aiUsage.count({ where: { organizationId: pro.orgId, unit: 'images' } })
    ).toBe(0);
    // 2026-10-10 on prod: the refusal left no trace in the backend log, so
    // nobody could say why the first try failed and the second did not.
    const log = readFileSync(join(__dirname, '..', '.logs', 'backend.log'), 'utf8');
    expect(log).toContain('[ai-image] refused by the safety filter (moderation_blocked)');
  } finally {
    await pro.remove();
  }
});

// No plan, no AI: every route that reaches a model refuses an organisation
// without a subscription before anything is sent to OpenAI (P5 #17; the
// client hides these behind tier.ai, media.controller.ai-gates.spec checks the
// decorators — this checks what they do).
test('an organisation without a plan gets 402 from every AI route, and OpenAI hears nothing', async () => {
  const free = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  await prisma.subscription.deleteMany({ where: { organizationId: free.orgId } });
  const marker = `no-plan-${Date.now()}`;
  try {
    for (const [route, data] of [
      ['/media/generate-image', { prompt: marker }],
      ['/media/generate-image-with-prompt', { prompt: marker }],
      ['/media/generate-post-design', { prompt: marker, platform: 'instagram' }],
      ['/media/generate-carousel-design', { prompt: marker, platform: 'instagram', slides: 3 }],
      ['/media/suggest-hashtags', { text: marker }],
      ['/media/brand-voice-check', { text: marker }],
      ['/media/search-templates', { query: marker }],
      // Splitting a long post into a thread asks OpenAI too.
      ['/posts/separate-posts', { content: `${marker} ${'word '.repeat(80)}`, len: 200 }],
    ] as const) {
      expect((await free.api.post(route, { data })).status(), route).toBe(402);
    }
    const seen = await free.api.get(`http://localhost:58090/__seen?text=${marker}`);
    expect((await seen.json()).count).toBe(0);
  } finally {
    await free.remove();
  }
});

// Studio shows how far a carousel is: the stream says when the text is being
// written and as each background is ready, then sends the carousel.
test('a carousel streamed: its steps, then the slides, paid like the plain one', async () => {
  test.setTimeout(90_000);
  const pro = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  try {
    const before = await imagesLeft(pro.api);
    const res = await pro.api.post('/media/generate-carousel-design/stream', {
      data: { prompt: `Three tips for a tidy desk ${Date.now()}`, platform: 'instagram-feed', slidesCount: 3 },
    });
    expect(res.status(), (await res.text()).slice(0, 300)).toBe(201);
    expect(res.headers()['content-type']).toMatch(/^text\/event-stream/);
    const events = (await res.text())
      .split('\n\n')
      .filter((block) => block.startsWith('data: '))
      .map((block) => JSON.parse(block.slice(6)));
    expect(events[0]).toEqual({ step: 'slides' });
    const backgrounds = events.filter((e) => e.step === 'backgrounds');
    expect(backgrounds[0]).toMatchObject({ done: 0 });
    expect(backgrounds.at(-1).done).toBe(backgrounds.at(-1).total);
    const last = events.at(-1);
    expect(last.done).toBe(true);
    expect(last.result.slides).toHaveLength(3);
    // Paid per new background; one the cache already had (fake-openai gives
    // every run the same picture prompt) costs nothing.
    const slides: { backgroundUrl: string; cacheHit: boolean }[] = last.result.slides;
    const made = new Set(slides.filter((slide) => !slide.cacheHit).map((slide) => slide.backgroundUrl)).size;
    expect(made).toBeLessThanOrEqual(backgrounds.at(-1).total);
    expect(before - (await imagesLeft(pro.api))).toBe(made);
  } finally {
    await pro.remove();
  }
});

// A carousel can outlast the browser's wait. Asked again (a timeout, a second
// click), it was designed again from nothing and every picture paid twice.
test('the same carousel asked for twice is made and paid for once', async () => {
  test.setTimeout(90_000);
  const pro = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  try {
    const before = await imagesLeft(pro.api);
    const data = { prompt: `Two tips for a quiet office ${Date.now()}`, platform: 'instagram-feed', slidesCount: 2 };
    const [first, second] = await Promise.all([
      pro.api.post('/media/generate-carousel-design', { data }),
      pro.api.post('/media/generate-carousel-design', { data }),
    ]);
    expect(first.status(), await first.text()).toBe(201);
    expect(second.status(), await second.text()).toBe(201);
    const spent = before - (await imagesLeft(pro.api));
    // Paid once, for the backgrounds that were new; one the cache already
    // had (fake-openai gives every run the same picture prompt) is free.
    const firstSlides: { backgroundUrl: string; cacheHit: boolean }[] = (await first.json()).slides;
    const made = new Set(firstSlides.filter((slide) => !slide.cacheHit).map((slide) => slide.backgroundUrl)).size;
    expect(spent).toBe(made);
    expect(spent).toBeLessThanOrEqual(2);

    const again = await pro.api.post('/media/generate-carousel-design', { data });
    expect(again.status()).toBe(201);
    const slides: { backgroundUrl: string; cacheHit: boolean }[] = (await again.json()).slides;
    expect(slides).toHaveLength(2);
    expect(slides.every((slide) => slide.cacheHit)).toBe(true);
    expect((await first.json()).slides.map((slide: { backgroundUrl: string }) => slide.backgroundUrl)).toEqual(
      slides.map((slide) => slide.backgroundUrl)
    );
    expect(before - (await imagesLeft(pro.api))).toBe(spent);
  } finally {
    await pro.remove();
  }
});

// Studio "From a link": an address that is not a public https page is refused
// before the server fetches anything, and costs nothing.
test('a design from a link to an internal address is refused and costs no credit', async () => {
  const pro = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  try {
    const before = await imagesLeft(pro.api);
    for (const [route, extra] of [
      ['/media/generate-post-design', {}],
      ['/media/generate-carousel-design', { slidesCount: 2 }],
    ] as const) {
      const res = await pro.api.post(route, {
        data: { sourceUrl: 'https://169.254.169.254/latest/meta-data', platform: 'instagram-feed', ...extra },
      });
      expect(res.status(), `${route} ${await res.text()}`).toBe(422);
      expect((await res.json()).message).toContain('We could not read an article at that address');
    }
    // http and a link with no prompt-or-link at all never reach the service.
    expect(
      (await pro.api.post('/media/generate-post-design', {
        data: { sourceUrl: 'http://blog.example/post', platform: 'instagram-feed' },
      })).status()
    ).toBe(400);
    expect(await imagesLeft(pro.api)).toBe(before);
  } finally {
    await pro.remove();
  }
});

// 2026-10-10 on prod: the same prompt was refused once and drawn the next
// time. gpt-image's default moderation ("auto") turns away ordinary marketing
// prompts at random; "low" is OpenAI's documented, policy-compliant setting
// for fewer false refusals.
test('images are asked for with low moderation', async () => {
  const pro = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  try {
    const res = await pro.api.post('/media/generate-image', { data: { prompt: `a cup of coffee ${Date.now()}` } });
    expect(res.status()).toBe(201);
    const seen = (await (await fetch('http://localhost:58090/__requests')).json()) as { path: string; moderation?: string }[];
    expect(seen.filter((r) => r.path === '/v1/images/generations').at(-1)?.moderation).toBe('low');
  } finally {
    await pro.remove();
  }
});

// AI Generate makes the background in the design's own shape. The editor sends
// its format key ('x-post'), which the server used to size as the 4:5 default:
// an X post got a portrait picture cropped to a strip.
test('AI Generate asks for the background in the shape of the format', async () => {
  const pro = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  // Backgrounds are cached per shape; a cached one would hide the request.
  const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:56379');
  const sizes = async () =>
    ((await (await fetch('http://localhost:58090/__requests')).json()) as { path: string; size?: string }[])
      .filter((r) => r.path === '/v1/images/generations')
      .map((r) => r.size);
  const generate = async (platform: string) => {
    const keys = await redis.keys('bg:*');
    if (keys.length) await redis.del(...keys);
    const before = (await sizes()).length;
    const res = await pro.api.post('/media/generate-post-design', {
      data: { prompt: `Autumn coffee week ${Date.now()}`, platform },
    });
    expect(res.status(), await res.text()).toBe(201);
    return (await sizes()).slice(before);
  };
  try {
    expect(await generate('x-post')).toContain('1536x1024');
    expect(await generate('pinterest-pin')).toContain('1024x1536');
    expect(await generate('instagram-square')).toContain('1024x1024');
  } finally {
    redis.disconnect();
    await pro.remove();
  }
});
