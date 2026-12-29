import { expect, test } from '@playwright/test';
import { database, throwawayOrg } from '../helpers';

// The allowances the paywall lists per plan (plan.features.ts), checked where
// the backend enforces them: AI images (subscription.service checkCredits and
// the media route), outgoing webhooks and Auto Post feeds (permissions.service).
// A trial has its own AI allowance whatever the plan (trialAiAllowance).

const prisma = database();
const orgs: { remove: () => Promise<void> }[] = [];
const org = async (options: Parameters<typeof throwawayOrg>[1]) => {
  const created = await throwawayOrg(prisma, options);
  orgs.push(created);
  return created;
};
test.afterAll(async () => {
  for (const created of orgs) await created.remove();
  await prisma.$disconnect();
});

const useImages = (organizationId: string, count: number) =>
  prisma.credits.create({ data: { organizationId, credits: count, type: 'ai_images' } });

const imagesLeft = async (api: Awaited<ReturnType<typeof org>>['api']) => {
  const res = await api.get('/copilot/credits?type=ai_images');
  expect(res.status()).toBe(200);
  return (await res.json()).credits as number;
};

test.describe('AI images a month', () => {
  test('Starter has 75; at 75 used the next image is refused before any AI call', async () => {
    const { api, orgId } = await org({ tier: 'STANDARD', totalChannels: 3, channels: 0 });
    expect(await imagesLeft(api)).toBe(75);

    await useImages(orgId, 75);
    expect(await imagesLeft(api)).toBe(0);
    const res = await api.post('/media/generate-image', { data: { prompt: 'a cup of coffee' } });
    expect(res.status()).toBe(402);
    expect((await res.json()).message).toContain('No image generation credits');
  });

  test('Pro has 200 once paid, but a Pro trial has the trial\'s 10', async () => {
    const paid = await org({ tier: 'PRO', totalChannels: 6, channels: 0 });
    await useImages(paid.orgId, 30);
    expect(await imagesLeft(paid.api)).toBe(170);

    const trial = await org({ tier: 'PRO', totalChannels: 6, channels: 0, isTrailing: true });
    expect(await imagesLeft(trial.api)).toBe(10);

    // The assistant too: 50 questions on a trial, the plan's 2,200 once paid.
    const agentLeft = async (api: typeof trial.api) =>
      (await (await api.get('/copilot/credits?type=ai_agent')).json()) as { credits: number; limit: number };
    expect(await agentLeft(trial.api)).toEqual({ credits: 50, limit: 50 });
    expect(await agentLeft(paid.api)).toEqual({ credits: 2200, limit: 2200 });
  });

  test('Business has 600 once paid', async () => {
    const { api } = await org({ tier: 'ULTIMATE', totalChannels: 12, channels: 0 });
    expect(await imagesLeft(api)).toBe(600);
  });
});

test('Starter holds 2 outgoing webhooks and refuses a third', async () => {
  const { api, channelIds } = await org({ tier: 'STANDARD', totalChannels: 3, channels: 1, provider: 'linkedin' });
  const webhook = (n: number) => ({
    data: { name: `stack-cap-${n}`, url: `https://example.com/hooks/${n}`, integrations: [{ id: channelIds[0] }] },
  });
  expect((await api.post('/webhooks', webhook(1))).status()).toBe(201);
  expect((await api.post('/webhooks', webhook(2))).status()).toBe(201);
  const third = await api.post('/webhooks', webhook(3));
  expect(third.status()).toBe(402);
  expect((await third.json()).message).toContain('maximum number of webhooks');
});

test.describe('Auto Post feeds', () => {
  const feed = (n: number) => ({
    id: '',
    title: `stack feed ${n}`,
    onSlot: true,
    syncLast: false,
    url: `https://example.com/feed-${n}.xml`,
    active: false,
    addPicture: false,
    generateContent: true,
    integrations: [],
  });
  const seedFeeds = (organizationId: string, count: number) =>
    prisma.autoPost.createMany({
      data: Array.from({ length: count }, (_, n) => ({
        organizationId,
        title: `seeded ${n}`,
        onSlot: true,
        syncLast: false,
        url: `https://example.com/seeded-${n}.xml`,
        lastUrl: '',
        active: false,
        addPicture: false,
        generateContent: true,
        integrations: '[]',
      })),
    });

  test('Starter holds 5 feeds and refuses a 6th, naming what each plan holds', async () => {
    const { api, orgId } = await org({ tier: 'STANDARD', totalChannels: 3, channels: 0 });
    await seedFeeds(orgId, 5);
    const res = await api.post('/autopost', { data: feed(6) });
    expect(res.status()).toBe(402);
    expect((await res.json()).message).toContain('Starter (5 RSS feeds), Pro (10) and Business (25)');
  });

  test('Pro with 10 feeds refuses an 11th; Business with 10 does not', async () => {
    const pro = await org({ tier: 'PRO', totalChannels: 6, channels: 0 });
    await seedFeeds(pro.orgId, 10);
    expect((await pro.api.post('/autopost', { data: feed(11) })).status()).toBe(402);

    // feed() sends no lastUrl, like a plain API client; `not 402` let a 500 through.
    const business = await org({ tier: 'ULTIMATE', totalChannels: 12, channels: 0 });
    await seedFeeds(business.orgId, 10);
    expect((await business.api.post('/autopost', { data: feed(11) })).status()).toBe(201);
  });

  // A feed could be switched back on past the plan's feeds (made on Pro, then
  // moved to Starter). Switching off stays possible.
  test('a plan cannot switch on more feeds than it holds, only off', async () => {
    const starter = await org({ tier: 'STANDARD', totalChannels: 3, channels: 0 });
    await seedFeeds(starter.orgId, 6);
    const seeded = await prisma.autoPost.findMany({ where: { organizationId: starter.orgId }, orderBy: { title: 'asc' } });
    for (const f of seeded.slice(0, 5)) {
      expect((await starter.api.post(`/autopost/${f.id}/active`, { data: { active: true } })).status()).toBe(201);
    }
    const sixth = await starter.api.post(`/autopost/${seeded[5].id}/active`, { data: { active: true } });
    expect(sixth.status()).toBe(402);
    expect((await prisma.autoPost.findUniqueOrThrow({ where: { id: seeded[5].id } })).active).toBe(false);
    expect((await starter.api.post(`/autopost/${seeded[0].id}/active`, { data: { active: false } })).status()).toBe(201);
  });

  // A feed that does not exist (or is another org's) answered 500.
  test('an unknown feed is 404 on edit, switch and delete', async () => {
    const pro = await org({ tier: 'PRO', totalChannels: 6, channels: 0 });
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await pro.api.put(`/autopost/${unknown}`, { data: feed(9) })).status()).toBe(404);
    expect((await pro.api.post(`/autopost/${unknown}/active`, { data: { active: false } })).status()).toBe(404);
    expect((await pro.api.delete(`/autopost/${unknown}`)).status()).toBe(404);
  });

  // Two feeds created at once both passed the count of the guard.
  test('one feed left on Pro, two created at once: only one is', async () => {
    const pro = await org({ tier: 'PRO', totalChannels: 6, channels: 0 });
    await seedFeeds(pro.orgId, 9);
    const statuses = (
      await Promise.all([feed(21), feed(22)].map((data) => pro.api.post('/autopost', { data })))
    ).map((r) => r.status());
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(await prisma.autoPost.count({ where: { organizationId: pro.orgId, deletedAt: null } })).toBe(10);
  });
});

// The 11th image of a trial: the trial's wording and "End the trial now",
// not the paid plan's "no credits remaining".
test('a trial at its 10 AI images is told so, with the trial wording', async () => {
  const trial = await org({ tier: 'PRO', totalChannels: 8, channels: 0, isTrailing: true });
  await useImages(trial.orgId, 10);
  const res = await trial.api.post('/media/generate-image', { data: { prompt: 'A loaf of bread' } });
  expect(res.status(), await res.text()).toBe(402);
  expect(await res.json()).toMatchObject({
    trial: true,
    message: 'Your free trial includes 10 AI images. Your Pro plan includes 200 AI images a month. End the trial to start your plan now.',
  });
});
