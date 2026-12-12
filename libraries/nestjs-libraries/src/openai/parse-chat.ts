import OpenAI from 'openai';
import { deepWithoutLongDashes } from '@gitroom/helpers/utils/long.dashes';
import {
  AiUsageEvent,
  recordAiUsage,
} from '@gitroom/nestjs-libraries/services/ai-usage.record';
import { timeAiCall } from '@gitroom/nestjs-libraries/ai-cost/ai-call.metric';
import { isAiOutage } from '@gitroom/nestjs-libraries/openai/ai-outage';
import { withModelParams } from '@gitroom/nestjs-libraries/openai/models';

// About one call in 300 stalls at OpenAI (measured 2026-12-12, on gpt-4.1 and
// gpt-6-luna alike), while a normal one answers in 1 to 6 seconds. Waiting out
// the client's whole timeout left a customer looking at a spinner for a minute
// and a half. The first try gets less; the next keep the client's timeout, for
// the rare answer that really takes that long. Three tries in all, the number
// the SDK makes by default, with its first pause between them.
const FIRST_TRY_MS = 30_000;
const PAUSE_MS = 500;

const createUnlessStalled = async (openai: OpenAI, body: any) => {
  try {
    return await openai.chat.completions.create(body, { timeout: FIRST_TRY_MS, maxRetries: 0 });
  } catch (err) {
    if (!isAiOutage(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    return openai.chat.completions.create(body, { maxRetries: 1 });
  }
};

/**
 * openai-node 6.x: `chat.completions.parse()` rejects `response_format`
 * ("Unknown parameter") because it routes to the Responses API. Use `.create()`
 * with the same `zodResponseFormat()` body — the server still enforces the JSON
 * schema (strict) — and JSON.parse the content ourselves, preserving the
 * `{ choices: [{ message: { parsed } }] }` shape so call sites stay unchanged.
 *
 * Shared by OpenaiService and StudioAiService so the fix lives in one place and
 * the two can't drift back to the broken `.parse()` call.
 *
 * `meter` (optional) reports token usage to the observational AiUsage sink —
 * being the single funnel for structured text completions makes this the one
 * place where every retry attempt is naturally counted.
 */
export async function parseChat(
  openai: OpenAI,
  body: any,
  meter?: Pick<AiUsageEvent, 'organizationId' | 'engine'>
): Promise<{
  choices: Array<{ message: { parsed: any; content: string | null } }>;
}> {
  const completion = (await timeAiCall(
    meter?.engine ?? 'unmetered',
    body?.model ?? 'unknown',
    () => createUnlessStalled(openai, withModelParams(body))
  )) as unknown as {
    choices: Array<{ message: { content: string | null } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number };
    };
  };
  if (meter) {
    recordAiUsage({
      ...meter,
      model: body?.model ?? 'unknown',
      inputAmount: completion.usage?.prompt_tokens ?? 0,
      outputAmount: completion.usage?.completion_tokens ?? 0,
      cachedAmount: completion.usage?.prompt_tokens_details?.cached_tokens ?? 0,
    });
  }
  return {
    choices: completion.choices.map((c) => {
      const content = c.message?.content ?? null;
      let parsed: any = null;
      if (content) {
        try {
          // No long dashes in what customers read: the prompts
          // ask for none, this makes sure.
          parsed = deepWithoutLongDashes(JSON.parse(content));
        } catch {
          parsed = null;
        }
      }
      return { message: { parsed, content } };
    }),
  };
}
