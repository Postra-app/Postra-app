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
   *  Studio copy. gpt-4.1 retires 14 Jan 2027. */
  text: 'gpt-4.1',
  /** Cheap texts at volume: AutoPost captions from an article.
   *  gpt-4.1-mini retires 14 Jan 2027. */
  textLight: 'gpt-4.1-mini',
  /** Reading pictures: Studio layouts and alt text. gpt-4o retires
   *  14 Jan 2027. */
  vision: 'gpt-4o',
  /** Reading a photo cheaply, at 512 px with detail "low": the retouch
   *  decision. */
  visionLight: 'gpt-4.1-mini',
  /** Structured output for the graph that inserts generated posts. */
  structured: 'gpt-4o-2024-08-06',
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
