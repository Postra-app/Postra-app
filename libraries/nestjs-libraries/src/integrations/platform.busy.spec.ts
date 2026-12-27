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
jest.mock('@gitroom/helpers/utils/timer', () => ({ timer: jest.fn(async () => undefined) }));

import { SocialAbstract } from './social.abstract';

// A platform that is down for a minute used to fail the post on the first 503.
class Provider extends SocialAbstract {
  identifier = 'test';
  verdict?: 'bad-body';
  override handleErrors() {
    return this.verdict && { type: this.verdict, value: 'Daily limit reached' };
  }
}
const answers = (...statuses: number[]) => {
  let i = 0;
  return jest.fn(async () => new Response('{}', { status: statuses[Math.min(i++, statuses.length - 1)] }));
};
const setup = (...statuses: number[]) => {
  const provider = new Provider();
  const sent = answers(...statuses);
  (provider as any).httpFetch = sent;
  return { provider, sent, post: () => provider.fetch('https://api.example.com/post', { method: 'POST', body: '{}' }) };
};

beforeEach(() => {
  ctx = {};
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

it('a 503 that passes is not a failure', async () => {
  const { post, sent } = setup(503, 503, 200);
  expect((await post()).status).toBe(200);
  expect(sent).toHaveBeenCalledTimes(3);
});

it.each([429, 503])('%s every time, nothing taken: the publish may run again', async (status) => {
  const { provider, post, sent } = setup(status);
  await expect(provider.runInConcurrent(post)).rejects.toMatchObject({ type: 'platform_busy', nonRetryable: false });
  expect(sent).toHaveBeenCalledTimes(4);
});

it('not once the platform has taken something in this attempt', async () => {
  const { post } = setup(201, 503);
  await post();
  await expect(post()).rejects.toMatchObject({ type: 'bad_body', nonRetryable: true });
});

it('reading does not count as taken', async () => {
  const { provider, post } = setup(200, 503);
  await provider.fetch('https://api.example.com/me');
  await expect(post()).rejects.toMatchObject({ type: 'platform_busy' });
});

it.each([502, 504])('a post is not sent again after a %s: it may be out', async (status) => {
  const { post, sent } = setup(status);
  await expect(post()).rejects.toMatchObject({ type: 'bad_body', nonRetryable: true });
  expect(sent).toHaveBeenCalledTimes(1);
});

it("the platform's own verdict stays a verdict", async () => {
  const { provider, post } = setup(503);
  provider.verdict = 'bad-body';
  await expect(post()).rejects.toMatchObject({ type: 'bad_body', message: 'Daily limit reached' });
});

it('outside a publish nothing changes', async () => {
  ctx = undefined;
  await expect(setup(429).post()).rejects.toMatchObject({ type: 'bad_body', status: 429 });
});
