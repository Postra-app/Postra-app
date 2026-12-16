/**
 * Every OpenAI model Postra calls, by the job it does. The names used to be
 * written out in seven files, so moving off a model OpenAI retires meant a
 * hunt; now it is one line here. Each job can also be overridden with an
 * environment variable, so a successor can be tried on the stack or on the
 * canary without a release. The assistant's model has its own switch,
 * AGENT_MODEL (chat/agent-budget.ts).
 *
 * Retirement dates are OpenAI's (platform deprecations page): moving a job
 * off its model needs a quality check on the real model first, because the
 * prompts were tuned on these.
 */
export const AI_MODEL_DEFAULTS = {
  /** Short and long texts: post ideas, hashtags, rewrites, the post creator,
   *  Studio copy. */
  text: 'gpt-6-luna',
  /** Texts at volume: AutoPost captions from an article. */
  textLight: 'gpt-6-luna',
  /** Reading pictures: Studio layouts and alt text. */
  vision: 'gpt-6-luna',
  /** Reading a photo cheaply, at 512 px with detail "low": the retouch
   *  decision. */
  visionLight: 'gpt-6-luna',
  /** Structured output for the graph that inserts generated posts. */
  structured: 'gpt-6-luna',
  /** Captions from speech. whisper-1 retires 26 Feb 2027; its successor does
   *  not document segment timestamps, which the captions are built from, so
   *  changing this needs a code change too, not only a name. */
  transcribe: 'whisper-1',
  /** Pictures. Only gpt-image models: they return base64 and reject
   *  response_format. */
  image: 'gpt-image-2',
  /** Embeddings for matching Studio templates. */
  embed: 'text-embedding-3-small',
} as const;

export type AiModelJob = keyof typeof AI_MODEL_DEFAULTS;

/** The model for a job: its environment override when set, else the
 *  default above. */
export const aiModel = (
  job: AiModelJob,
  env: Record<string, string | undefined> = process.env
): string => {
  const override: Record<AiModelJob, string | undefined> = {
    text: env.AI_MODEL_TEXT,
    textLight: env.AI_MODEL_TEXT_LIGHT,
    vision: env.AI_MODEL_VISION,
    visionLight: env.AI_MODEL_VISION_LIGHT,
    structured: env.AI_MODEL_STRUCTURED,
    transcribe: env.AI_MODEL_TRANSCRIBE,
    image: env.AI_MODEL_IMAGE,
    embed: env.AI_MODEL_EMBED,
  };
  return override[job]?.trim() || AI_MODEL_DEFAULTS[job];
};

/** GPT-5 and later think before they answer unless told not to. */
const REASONS = /^gpt-([5-9]|[1-9]\d)/;

/**
 * A chat request with the parameters its model takes. Our texts are short
 * and the person is waiting, so a reasoning model is asked to answer
 * straight away. Left at its default effort it spends the answer's token
 * limit on thinking (ghost text came back empty, with no error) and refuses
 * `temperature`; the models before GPT-5 refuse `reasoning_effort`, also one
 * a call asked for.
 */
export const withModelParams = <T extends { model?: string }>(body: T): T => {
  if (REASONS.test(body.model ?? '')) return { reasoning_effort: 'none', ...body };
  const { reasoning_effort: _, ...rest } = body as T & { reasoning_effort?: string };
  return rest as T;
};
