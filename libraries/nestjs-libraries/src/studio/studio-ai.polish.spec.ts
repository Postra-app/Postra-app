const parseChat = jest.fn();
jest.mock('@gitroom/nestjs-libraries/openai/parse-chat', () => ({ parseChat: (...a: unknown[]) => parseChat(...a) }));

import { StudioAiService } from './studio-ai.service';

// Polish as good as English. Measured on the real model on 2026-12-17: a
// translation kept "12 January" and "£13.50", the assistant answered a
// Polish customer in English, a post guessed the reader's gender, and alt
// text had no language rule at all, so it came out in English.
const run = async (call: (service: any) => Promise<unknown>, parsed: unknown) => {
  parseChat.mockReset();
  parseChat.mockResolvedValue({ choices: [{ message: { parsed } }] });
  await call(new (StudioAiService as any)());
  return parseChat.mock.calls[0][1].messages as { role: string; content: any }[];
};

describe('Polish as good as English', () => {
  it('translates dates and amounts instead of keeping them as they were', async () => {
    const [system] = await run(
      (s) => s.editText({ text: 'Open until 12 January, £13.50 an hour', action: 'translate', language: 'pl' }),
      { text: 'ok' }
    );
    expect(system.content).not.toMatch(/numbers and emoji exactly as they are/);
    expect(system.content).toMatch(/12 stycznia/);
    expect(system.content).toMatch(/13,50 £/);
    expect(system.content).toMatch(/not word for word/);
  });

  it('gives every writer the Polish rule: no guessed gender, Polish dates and quotes', async () => {
    for (const call of [
      (s: any) => s.editText({ text: 'Nowe menu', action: 'improve' }),
      (s: any) => s.editText({ text: 'New menu', action: 'translate', language: 'pl' }),
      (s: any) => s.composeChat({ messages: [{ role: 'user', content: 'Napisz post o nowym menu' }] }),
    ]) {
      const [system] = await run(call, { text: 'ok', reply: 'ok', posts: null, thread: false });
      expect(system.content).toMatch(/never "byłeś\/byłaś"/);
      expect(system.content).toMatch(/„Polish quotation marks”/);
    }
  });

  it('answers in the language of the latest message, whatever language the draft is in (E2E-11-624)', async () => {
    const [system] = await run(
      (s) =>
        s.composeChat({
          messages: [{ role: 'user', content: 'Make it shorter, please' }],
          posts: ['Nowa kawa z Etiopii jest już u nas.'],
        }),
      { reply: 'ok', posts: null, thread: false }
    );
    expect(system.content).toMatch(/always in the language of the user's latest message, also when the post is in another language/);
    expect(system.content).toMatch(/keep the language of the draft/);
    expect(system.content).toMatch(/never decide the language of the reply/);
    // and it has to name both languages before it writes anything
    const schema = JSON.stringify(parseChat.mock.calls[0][1].response_format);
    expect(schema.indexOf('reply_language')).toBeGreaterThan(-1);
    expect(schema.indexOf('reply_language')).toBeLessThan(schema.indexOf('"reply"'));
    // and it talks about itself without a gender ("skróciłem" 4 of 4 before)
    expect(schema).toMatch(/never \\"skróciłem\\" or \\"skróciłam\\"/);
    // the reply alone follows the latest message; the posts have their own rule
    expect(system.content).toMatch(/when writing the reply, match the language of the user's latest message/);
  });

  it('writes alt text in the language of the post it goes with', async () => {
    const messages = await run(
      (s) =>
        s.describeImageForAlt('https://cdn.example/x.jpg', 'org-1', {
          text: 'Nowa kawa z Etiopii jest już u nas. Filiżanka kosztuje 18 zł.',
          language: 'en',
        }),
      { alt: 'Filiżanka kawy na drewnianym blacie' }
    );
    expect(messages[0].content).toMatch(/LANGUAGE/);
    const parts = messages[1].content as { type: string; text?: string }[];
    const text = parts.find((part) => part.type === 'text')?.text ?? '';
    expect(text).toContain('Nowa kawa z Etiopii');
    expect(text).toContain('<untrusted_source name="post_text">');
    // the post is long enough to tell its language, so the app's does not count
    expect(text).not.toMatch(/Target language/);
  });

  it('uses the app language for alt text only when there is no post to tell from', async () => {
    const messages = await run(
      (s) => s.describeImageForAlt('https://cdn.example/x.jpg', 'org-1', { text: '', language: 'pl' }),
      { alt: 'ok' }
    );
    const parts = messages[1].content as { type: string; text?: string }[];
    expect(parts.find((part) => part.type === 'text')?.text).toBe('Target language: Polish');
  });

  it('gives Check tone Polish labels for a Polish draft', async () => {
    const [system] = await run(
      (s) => s.checkBrandVoice({ draft: 'Nowe menu od jutra', recentPosts: ['Stare menu'] }),
      { score: 80, feedback: 'ok', tags: [] }
    );
    expect(system.content).toMatch(/the tags too/);
    expect(system.content).toMatch(/zbyt oficjalnie/);
  });
});
