import OpenAI from 'openai';
import {
  deepWithoutLongDashes,
  withoutLongDashes,
} from '@gitroom/helpers/utils/long.dashes';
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

const ESCAPES: Record<string, string> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};

/**
 * The value of one string field of a JSON object that is still arriving:
 * what has come so far, decoded, or null before the field has started. An
 * escape cut in half at the end waits for the next piece.
 */
export const partialStringField = (json: string, key: string): string | null => {
  const opening = new RegExp(`(?<!\\\\)"${key}"\\s*:\\s*"`).exec(json);
  if (!opening) return null;
  let out = '';
  for (let i = opening.index + opening[0].length; i < json.length; i++) {
    const c = json[i];
    if (c === '"') return out;
    if (c !== '\\') {
      out += c;
      continue;
    }
    const next = json[i + 1];
    if (next === undefined) return out;
    if (next === 'u') {
      const hex = json.slice(i + 2, i + 6);
      if (hex.length < 4) return out;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 5;
      continue;
    }
    out += ESCAPES[next] ?? next;
    i += 1;
  }
  return out;
};

/**
 * parseChat, streamed: the same structured answer, metered the same way, and
 * `onText` gets the named string field as it grows, so a person sees the text
 * being written instead of a spinner. Only the start is guarded like
 * parseChat: once the first piece has arrived, an error is the caller's.
 */
export async function streamParsedChat(
  openai: OpenAI,
  body: any,
  meter: Pick<AiUsageEvent, 'organizationId' | 'engine'>,
  onText: (text: string) => void,
  field = 'text'
): Promise<any> {
  const request = {
    ...withModelParams(body),
    stream: true,
    stream_options: { include_usage: true },
  };
  return timeAiCall(meter.engine ?? 'unmetered', body?.model ?? 'unknown', async () => {
    const stream = (await createUnlessStalled(openai, request)) as unknown as AsyncIterable<{
      choices?: Array<{ delta?: { content?: string | null } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      } | null;
    }>;
    let content = '';
    let usage: any = null;
    let shown = '';
    for await (const chunk of stream) {
      if (chunk.usage) usage = chunk.usage;
      const delta = chunk.choices?.[0]?.delta?.content;
      if (!delta) continue;
      content += delta;
      const partial = partialStringField(content, field);
      if (partial === null) continue;
      const clean = withoutLongDashes(partial);
      if (clean !== shown) {
        shown = clean;
        onText(clean);
      }
    }
    recordAiUsage({
      ...meter,
      model: body?.model ?? 'unknown',
      inputAmount: usage?.prompt_tokens ?? 0,
      outputAmount: usage?.completion_tokens ?? 0,
      cachedAmount: usage?.prompt_tokens_details?.cached_tokens ?? 0,
    });
    try {
      return deepWithoutLongDashes(JSON.parse(content));
    } catch {
      return null;
    }
  });
}
