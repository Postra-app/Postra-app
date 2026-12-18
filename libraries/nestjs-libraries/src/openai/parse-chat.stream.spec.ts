import OpenAI from 'openai';
import { partialStringField, streamParsedChat } from './parse-chat';

jest.mock('@gitroom/nestjs-libraries/services/ai-usage.record', () => ({
  recordAiUsage: jest.fn(),
}));
import { recordAiUsage } from '@gitroom/nestjs-libraries/services/ai-usage.record';

// A real client over a stubbed network that sends the answer in pieces, the
// way OpenAI streams it.
const sse = (pieces: string[], usage = { prompt_tokens: 40, completion_tokens: 12 }) => {
  const events = [
    ...pieces.map((content) => ({ choices: [{ index: 0, delta: { content } }] })),
    { choices: [], usage },
  ];
  const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
};
const client = (response: () => Response) =>
  new OpenAI({ apiKey: 'sk-test', fetch: (async () => response()) as any });

describe('partialStringField', () => {
  it('is null until the field has started', () => {
    expect(partialStringField('{"notes":"plan", "te', 'text')).toBeNull();
  });

  it('gives what has arrived so far, decoded', () => {
    expect(partialStringField('{"notes":"x","text":"Fresh bread\\nfrom 8 \\"today', 'text')).toBe(
      'Fresh bread\nfrom 8 "today'
    );
  });

  it('stops at the closing quote', () => {
    expect(partialStringField('{"text":"Done","more":"x"}', 'text')).toBe('Done');
  });

  it('waits for an escape cut in half', () => {
    expect(partialStringField('{"text":"Caf\\u00', 'text')).toBe('Caf');
    expect(partialStringField('{"text":"Caf\\u00e9', 'text')).toBe('Café');
    expect(partialStringField('{"text":"a\\', 'text')).toBe('a');
  });

  it('does not take a "text" quoted inside another value', () => {
    expect(partialStringField('{"notes":"say \\"text\\": \\"no\\"","text":"yes', 'text')).toBe('yes');
  });
});

describe('streamParsedChat', () => {
  it('shows the text as it is written and returns the whole answer, metered', async () => {
    const seen: string[] = [];
    const parsed = await streamParsedChat(
      client(() => sse(['{"notes":"short",', '"text":"Sour', 'dough is ', 'back — from 8"}'])),
      { model: 'gpt-6-luna', messages: [] },
      { organizationId: 'org-1', engine: 'studio' },
      (text) => seen.push(text)
    );
    expect(seen).toEqual(['Sour', 'Sourdough is ', 'Sourdough is back - from 8']);
    expect(parsed).toEqual({ notes: 'short', text: 'Sourdough is back - from 8' });
    expect(recordAiUsage).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org-1', engine: 'studio', inputAmount: 40, outputAmount: 12 })
    );
  });

  it('asks OpenAI for a stream that reports its usage', async () => {
    let sent: any;
    const openai = new OpenAI({
      apiKey: 'sk-test',
      fetch: (async (_u: any, init: RequestInit) => {
        sent = JSON.parse(String(init.body));
        return sse(['{"text":"ok"}']);
      }) as any,
    });
    await streamParsedChat(openai, { model: 'gpt-6-luna', messages: [] }, { organizationId: null, engine: 'studio' }, () => undefined);
    expect(sent).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });
});
