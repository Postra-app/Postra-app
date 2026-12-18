const parseChat = jest.fn();
const streamParsedChat = jest.fn();
jest.mock('@gitroom/nestjs-libraries/openai/parse-chat', () => ({
  parseChat: (...a: unknown[]) => parseChat(...a),
  streamParsedChat: (...a: unknown[]) => streamParsedChat(...a),
}));

import { StudioAiService } from './studio-ai.service';

// The composer's AI ribbon (Improve, Shorten, Adapt…): the model likes long
// dashes, and K. wants none in what customers read (10-09).
describe('composer AI rewrite', () => {
  it('returns the text without long dashes', async () => {
    parseChat.mockResolvedValue({
      choices: [{ message: { parsed: { text: 'Plan a month in one afternoon — then relax.' } } }],
    });
    const service = new (StudioAiService as any)();
    await expect(service.editText({ text: 'x', action: 'shorten' })).resolves.toEqual({
      text: 'Plan a month in one afternoon - then relax.',
    });
    const system = parseChat.mock.calls[0][1].messages[0].content as string;
    expect(system).toMatch(/Never use em dashes/);
  });
});

describe('composer AI in the customer’s style', () => {
  const prompt = async (input: Record<string, unknown>) => {
    parseChat.mockReset();
    parseChat.mockResolvedValue({ choices: [{ message: { parsed: { text: 'ok' } } }] });
    await new (StudioAiService as any)().editText({ text: 'Our new menu', ...input });
    return parseChat.mock.calls[0][1].messages as { role: string; content: string }[];
  };

  it('gives the model the writing rules and their posts, and the caption last', async () => {
    const messages = await prompt({ action: 'improve', platform: 'threads', ownPosts: ['We open at 7. Bring a mug.'] });
    expect(messages[0].content).toContain('HOW TO WRITE THE POST');
    expect(messages[0].content).toContain('Threads: at most 500 characters');
    expect(messages[0].content).not.toContain('Bring a mug');
    expect(messages[1].content).toContain('We open at 7. Bring a mug.');
    expect(messages[2]).toEqual({ role: 'user', content: 'Our new menu' });
  });

  it('streamed, sends the model the same prompt, the writing style included', async () => {
    const input = { text: 'Our new menu', action: 'improve', platform: 'threads', ownPosts: ['We open at 7.'], style: 'Short, warm, no exclamation marks.' };
    const plain = await prompt(input);
    expect(plain[1].content).toContain('no exclamation marks');
    streamParsedChat.mockReset();
    streamParsedChat.mockResolvedValue({ text: 'ok' });
    const onText = jest.fn();
    await new (StudioAiService as any)().editText(input, 'org-1', onText);
    const [, body, meter, given] = streamParsedChat.mock.calls[0];
    expect(body.messages).toEqual(plain);
    expect(meter).toEqual({ organizationId: 'org-1', engine: 'studio' });
    expect(given).toBe(onText);
  });

  it('leaves a translation as it is', async () => {
    const messages = await prompt({ action: 'translate', language: 'pl' });
    expect(messages).toHaveLength(2);
    expect(messages[0].content).not.toContain('HOW TO WRITE THE POST');
  });

  it('translates into British English', async () => {
    const messages = await prompt({ action: 'translate', language: 'en' });
    expect(messages[0].content).toContain('British spelling');
  });
});

describe('what else the AI writes in English', () => {
  it.each([
    ['alt text', { alt: 'ok' }, (ai: any) => ai.describeImageForAlt('https://cdn.example.com/a.jpg')],
    [
      'the brand voice check',
      { score: 80, feedback: 'ok', tags: [] },
      (ai: any) => ai.checkBrandVoice({ caption: 'Our new menu', recentPosts: [], brand: null }),
    ],
  ])('%s uses British spelling', async (_name, parsed, run) => {
    parseChat.mockReset();
    parseChat.mockResolvedValue({ choices: [{ message: { parsed } }] });
    await run(new (StudioAiService as any)());
    expect(parseChat.mock.calls[0][1].messages[0].content).toContain('British spelling');
  });
});
