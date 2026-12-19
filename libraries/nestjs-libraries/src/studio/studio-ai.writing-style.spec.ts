const parseChat = jest.fn();
jest.mock('@gitroom/nestjs-libraries/openai/parse-chat', () => ({ parseChat: (...a: unknown[]) => parseChat(...a) }));

import { StudioAiService } from './studio-ai.service';

// "Show me my style" turned a file that said "end every post with: Small
// steps, every day." into "You close every post with the same brief
// sign-off" (E2E-11-630). The customer reads and edits that text, and it is
// all a later writer gets, so the line itself was gone. On the real model
// (gpt-6-luna, 2026-12-19) the old prompt kept the line in 1 of 3 runs, this
// one in 3 of 3.
describe('the writing style made from what the customer gave', () => {
  it('keeps a fixed sign-off or slogan word for word, in quotes', async () => {
    parseChat.mockReset();
    parseChat.mockResolvedValue({
      choices: [{ message: { parsed: { style: '- You end every post with "Small steps, every day."' } } }],
    });
    const result = await new (StudioAiService as any)().makeWritingStyle({
      fileText: 'End every single post with this exact line on its own: Small steps, every day.',
    });
    const [system] = parseChat.mock.calls[0][1].messages as { role: string; content: string }[];
    expect(system.content).toMatch(/copy that line exactly, in double quotes/);
    // The rule against names and offers must not strike the fixed line out.
    expect(system.content).toMatch(/Apart from those fixed lines, do not include/);
    expect(result.style).toContain('"Small steps, every day."');
  });
});
