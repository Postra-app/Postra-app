const create = jest.fn();
jest.mock('openai', () => ({
  __esModule: true,
  default: class {
    chat = { completions: { create } };
  },
}));

import { OpenaiService } from './openai.service';

// Splitting a post into a thread. The last post is whatever is left, so the
// prompt must not ask for a minimum length: gpt-6-luna followed such a rule
// word for word and answered with an explanation instead of a thread.
describe('OpenaiService.separatePosts', () => {
  beforeEach(() => {
    create.mockReset();
    create.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ posts: ['First part.', 'Rest.'] }) } }],
      usage: { prompt_tokens: 40, completion_tokens: 6 },
    });
  });

  it('asks for a maximum per post and lets the last one be short', async () => {
    expect(await new OpenaiService().separatePosts('First part. Rest.', 200, 'org-1')).toEqual({
      posts: ['First part.', 'Rest.'],
    });
    const system = create.mock.calls[0][0].messages[0].content as string;
    expect(system).toContain('at most 200 characters');
    expect(system).toContain('except the last');
    expect(system).not.toMatch(/minimum/i);
  });

  it('splits a part that came back too long instead of dropping its end', async () => {
    const long = 'Write down the last three complaints. Read them again a month later. They are useful.';
    create.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ posts: [long] }) } }],
    });
    const { posts } = await new OpenaiService().separatePosts(long, 70, 'org-1');
    expect(posts).toEqual([
      'Write down the last three complaints. Read them again a month later.',
      'They are useful.',
    ]);
    expect(create).toHaveBeenCalledTimes(1);
  });
});
