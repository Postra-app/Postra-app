import OpenAI from 'openai';
import { parseChat } from './parse-chat';

// A real client over a stubbed network, so the SDK's own timeouts and retries
// are part of the test.
const answer = () =>
  new Response(
    JSON.stringify({ choices: [{ message: { content: '{"text":"ok"}' } }] }),
    { headers: { 'content-type': 'application/json' } }
  );
const refused = (status: number) =>
  new Response(JSON.stringify({ error: { message: 'no' } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const stalled = (init?: RequestInit) =>
  new Promise<Response>((_, reject) =>
    init?.signal?.addEventListener('abort', () =>
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    )
  );

const run = (replies: ((init?: RequestInit) => Response | Promise<Response>)[]) => {
  const fetch = jest.fn(async (_url: any, init?: RequestInit) =>
    replies[Math.min(fetch.mock.calls.length, replies.length) - 1](init)
  );
  const openai = new OpenAI({ apiKey: 'sk-test', timeout: 90_000, fetch: fetch as any });
  return { fetch, result: parseChat(openai, { model: 'gpt-6-luna', messages: [] }) };
};

describe('parseChat when OpenAI stalls', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('gives up the first try after 30 seconds and answers from the second', async () => {
    const { fetch, result } = run([stalled, answer]);
    await jest.advanceTimersByTimeAsync(31_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect((await result).choices[0].message.parsed).toEqual({ text: 'ok' });
  });

  it('lets the second try take longer than the first', async () => {
    const slow = () =>
      new Promise<Response>((resolve) => setTimeout(() => resolve(answer()), 60_000));
    const { result } = run([stalled, slow]);
    await jest.advanceTimersByTimeAsync(91_000);
    expect((await result).choices[0].message.parsed).toEqual({ text: 'ok' });
  });

  it('still retries an overloaded API, three tries in all', async () => {
    const { fetch, result } = run([() => refused(500)]);
    const failed = expect(result).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(20_000);
    await failed;
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('does not repeat a request OpenAI refuses', async () => {
    const { fetch, result } = run([() => refused(400)]);
    const failed = expect(result).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(5_000);
    await failed;
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
