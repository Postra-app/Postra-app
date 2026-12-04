import { readFileSync } from 'fs';
import { join } from 'path';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { MockLanguageModelV3, convertArrayToReadableStream } from 'ai/test';
import { z } from 'zod';
import {
  AGENT_MAX_RUN_MS,
  AGENT_MAX_STEPS,
  agentRunBudget,
} from '@gitroom/nestjs-libraries/chat/agent-budget';

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

// A model that keeps asking for the tool for as long as it may, and answers
// in words only when tools are off: a long job (a month of drafts) or a run
// stuck between two tools. Each tool call takes `toolMs` of (fake) wall clock.
const busyAgent = (clock: { now: number }, toolMs: number, seen: string[]) =>
  new Agent({
    id: 'budget-test',
    name: 'budget-test',
    instructions: 'test',
    model: new MockLanguageModelV3({
      doStream: async (options: any) => {
        const toolsOff = options.toolChoice?.type === 'none';
        seen.push(toolsOff ? 'text' : 'tool');
        return {
          stream: convertArrayToReadableStream(
            (toolsOff
              ? [
                  { type: 'stream-start', warnings: [] },
                  { type: 'text-start', id: 't' },
                  { type: 'text-delta', id: 't', delta: 'Saved 12 drafts.' },
                  { type: 'text-end', id: 't' },
                  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
                ]
              : [
                  { type: 'stream-start', warnings: [] },
                  { type: 'tool-call', toolCallId: `call-${seen.length}`, toolName: 'slow', input: '{}' },
                  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
                ]) as never
          ),
        };
      },
    }),
    tools: {
      slow: createTool({
        id: 'slow',
        description: 'slow tool',
        inputSchema: z.object({}),
        execute: async () => {
          clock.now += toolMs;
          return { ok: true };
        },
      }),
    },
    defaultOptions: () => agentRunBudget(() => clock.now) as never,
  });

describe('agent run budget', () => {
  it('past the time ceiling, the run ends with an answer in words, not after a tool call', async () => {
    const clock = { now: 0 };
    const seen: string[] = [];
    const stream = await busyAgent(clock, 50_000, seen).stream('plan a month');
    const text = await stream.text;

    // 50 s per tool step: past 120 s after the third, then one step in words.
    const toolSteps = Math.ceil(AGENT_MAX_RUN_MS / 50_000);
    expect(seen).toEqual([...Array(toolSteps).fill('tool'), 'text']);
    expect(text).toBe('Saved 12 drafts.');
  });

  it('at the step limit, the last allowed step is the answer', async () => {
    const clock = { now: 0 };
    const seen: string[] = [];
    const stream = await busyAgent(clock, 0, seen).stream('loop');
    const text = await stream.text;

    expect(seen).toHaveLength(AGENT_MAX_STEPS);
    expect(seen.at(-1)).toBe('text');
    expect(text).toBe('Saved 12 drafts.');
  });

  it('is measured from the start of each run', () => {
    let now = 1_000;
    const { prepareStep } = agentRunBudget(() => now);
    now += AGENT_MAX_RUN_MS - 1;
    expect(prepareStep({ stepNumber: 1 })).toBeUndefined();
    now += 1;
    expect(prepareStep({ stepNumber: 1 })).toEqual({ toolChoice: 'none' });
  });

  it('is set on the assistant', () => {
    const source = readFileSync(join(__dirname, 'load.tools.service.ts'), 'utf8');
    expect(source).toMatch(/defaultOptions: \(\{ requestContext \}\) =>\s*\(\{\s*\.\.\.agentRunBudget\(\),/);
  });
});
