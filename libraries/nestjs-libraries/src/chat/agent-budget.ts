/**
 * A conversation that needs more than this many tool calls is not working, it
 * is looping. The fair use counts questions and is checked once, before the
 * question is taken; this ceiling is what bounds the cost of one question.
 */
export const AGENT_MAX_STEPS = 25;

/**
 * Wall-clock ceiling of one run. Steps bound the count, not the time: a run
 * kept its slot (agent-run-slot.ts) and the process kept working for as long
 * as the steps took, and the chat ends a slow run only when the browser
 * closes the connection. A normal answer takes a few seconds to well under a
 * minute.
 */
export const AGENT_MAX_RUN_MS = 120_000;

/**
 * How one run ends when it reaches a bound. The run used to stop right after
 * the step that crossed it, and that step was a tool call: a month of drafts
 * was saved, and the customer saw "Almost there..." turn into no answer at
 * all. Now, past the ceiling (or at the last allowed step), the next step may
 * not call a tool, so the model says in words what it did and what is left,
 * and the run ends there. Built when the run's options are resolved, which is
 * when the run starts.
 */
export const agentRunBudget = (
  now: () => number = Date.now,
  limitMs = AGENT_MAX_RUN_MS,
  maxSteps = AGENT_MAX_STEPS
) => {
  const end = now() + limitMs;
  return {
    maxSteps,
    prepareStep: ({ stepNumber }: { stepNumber: number }) =>
      now() >= end || stepNumber >= maxSteps - 1
        ? { toolChoice: 'none' as const }
        : undefined,
  };
};

/**
 * The OpenAI model behind the assistant (chat and MCP `ask_postra`).
 * AGENT_MODEL overrides it, so another model can be tried on a stack or on
 * production without a release.
 */
// gpt-5.6-luna since 2026-10-08: on the stack's agent scenarios (channels,
// schedule with UK time, Polish, next free slot, branded draft, reschedule)
// it used the same tools as gpt-5.5 and kept the "confirm before
// scheduling" rule, at ~1/25 of the price; gpt-5.4-mini scheduled without
// asking and put a "next free slot" post at the current minute.
export const AGENT_DEFAULT_MODEL = 'gpt-5.6-luna';
export const agentModelId = (value = process.env.AGENT_MODEL): string =>
  value?.trim() || AGENT_DEFAULT_MODEL;

/**
 * How long the model thinks before each step. OpenAI's default is medium;
 * low since 2026-12-18: on six questions to the real model (channels, a draft
 * on two channels, a reschedule, an image, a video, the monthly allowance),
 * twice each, low called the same tools and gave the same answers, about 8%
 * faster and with ~45% fewer reasoning tokens.
 * AGENT_REASONING_EFFORT overrides it, so a level can be tried on a stack or
 * on production without a release; an unknown value is ignored.
 */
export const AGENT_DEFAULT_REASONING_EFFORT = 'low';
const REASONING_EFFORTS = ['none', 'low', 'medium', 'high'] as const;
export type AgentReasoningEffort = (typeof REASONING_EFFORTS)[number];
export const agentReasoningEffort = (
  value = process.env.AGENT_REASONING_EFFORT
): AgentReasoningEffort => {
  const wanted = value?.trim().toLowerCase();
  return (REASONING_EFFORTS as readonly string[]).includes(wanted ?? '')
    ? (wanted as AgentReasoningEffort)
    : AGENT_DEFAULT_REASONING_EFFORT;
};

/**
 * OpenAI routes calls with the same prompt_cache_key to the same cache, so
 * one organisation's turns (same instructions, tools and history) hit it
 * more often; a cached input token costs a tenth.
 */
export const agentProviderOptions = (
  organizationId: string | undefined,
  reasoningEffort = agentReasoningEffort()
) => ({
  openai: {
    promptCacheKey: organizationId
      ? `postra-agent-${organizationId}`
      : 'postra-agent',
    reasoningEffort,
  },
});

import { getAuth } from '@gitroom/nestjs-libraries/chat/async.storage';

/**
 * The organisation of an agent run, as JSON. The chat sets `organization` on
 * the request context; a run through MCP (`ask_postra`) has it only as the
 * MCP auth info, or in the MCP request's scope; without it the run's usage
 * and prompt cache had no organisation.
 */
export const organizationOfRun = (requestContext: {
  get(key: string): unknown;
}): string | undefined => {
  const organization = requestContext.get('organization');
  if (typeof organization === 'string' && organization) return organization;
  const auth = requestContext.get('authInfo') ?? getAuth();
  return auth ? JSON.stringify(auth) : undefined;
};
