import { lastValueFrom, toArray } from 'rxjs';
import { historyMessages, PostraAgentRunner } from './postra.agent.runner';

// Opening a chat asks the runner for the thread (agent/connect). The default
// runner answered only from runs this process remembered, so a chat opened
// after a deploy or on the other server showed only the greeting.
describe('PostraAgentRunner', () => {
  const stored = [
    { id: 'm1', role: 'user', content: { format: 2, parts: [{ type: 'text', text: 'Picture of Bristol' }], content: 'Picture of Bristol' } },
    // An answer that was only a tool call has no text and is left out.
    { id: 'm2', role: 'assistant', content: { format: 2, parts: [{ type: 'reasoning', reasoning: '' }, { type: 'tool-invocation', toolInvocation: { state: 'call', toolName: 'manualPosting' } }] } },
    { id: 'm3', role: 'assistant', content: { format: 2, parts: [{ type: 'step-start' }, { type: 'text', text: 'Here it is.' }] } },
  ];

  it('answers a connect with the thread history from memory', async () => {
    const runner = new PostraAgentRunner(async () => stored);
    const events = await lastValueFrom(
      runner.connect({ threadId: 't-1' }).pipe(toArray())
    );
    expect(events.map((e: any) => e.type)).toEqual([
      'RUN_STARTED',
      'MESSAGES_SNAPSHOT',
      'RUN_FINISHED',
    ]);
    expect((events[1] as any).messages).toEqual([
      { id: 'm1', role: 'user', content: 'Picture of Bristol' },
      { id: 'm3', role: 'assistant', content: 'Here it is.' },
    ]);
  });

  it('a new chat connects to an empty history', async () => {
    const runner = new PostraAgentRunner(async () => []);
    const events = await lastValueFrom(runner.connect({ threadId: 'new' }).pipe(toArray()));
    expect((events[1] as any).messages).toEqual([]);
  });

  it('a failed read reaches the chat as an error, not as an empty chat', async () => {
    const runner = new PostraAgentRunner(async () => {
      throw new Error('database down');
    });
    await expect(lastValueFrom(runner.connect({ threadId: 't-1' }))).rejects.toThrow('database down');
  });

  it('keeps only user and assistant text', () => {
    expect(historyMessages([{ id: 's', role: 'system', content: { content: 'x' } }, ...stored]).map((m) => m.id)).toEqual(['m1', 'm3']);
  });
});
