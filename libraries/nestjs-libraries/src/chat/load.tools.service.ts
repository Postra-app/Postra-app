import { IMAGE_FORMATS_RULE } from '@gitroom/nestjs-libraries/upload/postable.image';
import { meterLanguageModel } from '@gitroom/nestjs-libraries/services/ai-usage.model-wrap';
import { Injectable, Logger } from '@nestjs/common';
import { Agent } from '@mastra/core/agent';
import type { AgentExecutionOptions } from '@mastra/core/agent';
import { openai } from '@ai-sdk/openai';
import { Memory } from '@mastra/memory';
import { pStore } from '@gitroom/nestjs-libraries/chat/mastra.store';
import { array, object, string } from 'zod';
import { ModuleRef } from '@nestjs/core';
import { toolList } from '@gitroom/nestjs-libraries/chat/tools/tool.list';
import { recordToolUses } from '@gitroom/nestjs-libraries/feature-events/tool.events';
import dayjs from 'dayjs';
import { ownPostsBlock, writingRules } from '@gitroom/nestjs-libraries/openai/writing-rules';
import { buildBrandAgentPrompt } from '@gitroom/nestjs-libraries/openai/brand-prompt';
import {
  languageRule,
  REPLY_LANGUAGE_RULE,
} from '@gitroom/nestjs-libraries/openai/language-rule';
import {
  agentRunBudget,
  organizationOfRun,
  agentModelId,
  agentProviderOptions,
} from '@gitroom/nestjs-libraries/chat/agent-budget';
import {
  brandedDraftRule,
  confirmationCardRule,
  schedulingRule,
  editorResultRule,
  videoEditorRule,
  postraQuestionsRule,
  runChannels,
  runChannelsRule,
  AI_ALLOWANCE_RULE,
  OCCASIONS_RULE,
} from '@gitroom/nestjs-libraries/chat/agent-instructions';
import {
  describeAgentRun,
  describeAgentStep,
  organizationIdFromContext,
} from '@gitroom/nestjs-libraries/chat/agent-trace';

/**
 * Working memory: what the agent should still know in the next conversation.
 * It used to be the Mastra starter's `{ proverbs: string[] }`, and the model
 * duly filed real work in it - a stored value read on 2026-09-09 was
 * `{"proverbs":["facebook integration id: d68ca68c-..."]}`. Whatever is here
 * rides along in every later prompt for this organisation, so the fields are
 * the few things worth carrying: what the user asked us to always do, where
 * they usually post, and what they are working on right now.
 *
 * Brand voice, colours and fonts are deliberately absent - those live in the
 * Brand Kit and are injected separately, and duplicating them here would let
 * the two drift apart.
 */
export const AgentState = object({
  standingInstructions: array(string())
    .default([])
    .describe(
      'Instructions the user asked to apply from now on, e.g. "never use emojis", "always mention our website". Add one when they say it, drop one when they take it back.'
    ),
  usualChannels: array(string())
    .default([])
    .describe('Channels this user posts to most often, by name.'),
  currentFocus: string()
    .default('')
    .describe(
      'What they are working on at the moment: a campaign, a launch, a product. One short line, replaced when it changes.'
    ),
  timezone: string()
    .default('')
    .describe('IANA timezone if the user mentions their local time.'),
});

const renderArray = (list: string[], show: boolean) => {
  if (!show) return '';
  return list.map((p) => `- ${p}`).join('\n');
};

// The org's Brand Kit is injected into requestContext by the /copilot/agent
// controller. Turn it into a prompt section so the agent writes in the user's
// voice and reflects their brand when generating images/designs.
const renderBrandKit = (raw?: string) => {
  if (!raw) return '';
  try {
    return buildBrandAgentPrompt(JSON.parse(raw));
  } catch {
    return '';
  }
};

// "How you write" travels inside the same Brand Kit JSON.
const styleOf = (raw?: string): string | null => {
  if (!raw) return null;
  try {
    const style = JSON.parse(raw)?.style;
    return typeof style === 'string' ? style : null;
  } catch {
    return null;
  }
};

@Injectable()
export class LoadToolsService {
  private readonly _runLogger = new Logger('AgentRun');

  constructor(private _moduleRef: ModuleRef) {}

  async loadTools() {
    return (
      await Promise.all<{ name: string; tool: any }>(
        toolList
          .map((p) => this._moduleRef.get(p, { strict: false }))
          .map(async (p) => ({
            name: p.name as string,
            // Each call is recorded as a feature use (tool.events.ts): the
            // in-app assistant and MCP clients reach these tools outside
            // any controller.
            tool: recordToolUses(p.name as string, await p.run()),
          }))
      )
    ).reduce(
      (all, current) => ({
        ...all,
        [current.name]: current.tool,
      }),
      {} as Record<string, any>
    );
  }

  async agent() {
    const tools = await this.loadTools();
    return new Agent({
      id: 'postra',
      name: 'postra',
      description: 'Agent that helps manage and schedule social media posts for users',
      instructions: ({ requestContext }) => {
        const ui: string = requestContext.get('ui' as never);
        const brandKit = renderBrandKit(
          requestContext.get('brandKit' as never) as string
        );
        const ownPosts = ownPostsBlock(
          requestContext.get('ownPosts' as never) as string[],
          styleOf(requestContext.get('brandKit' as never) as string)
        );
        // Static instructions first, the parts that change per call (time,
        // Brand Kit) last: OpenAI caches only an identical prompt prefix, and
        // a timestamp on the first line meant no call was ever served from
        // cache (P5, AiUsage.cachedAmount 0 on ~3.5k-token prompts).
        return `
      You are an agent that helps manage and schedule social media posts for users, you can:
        - Schedule posts into the future, or now, adding texts, images and videos
        - Generate pictures for posts
        - Generate videos for posts
        - Generate text for posts
        - Create a complete ready-to-post branded post in ONE step - the caption in the brand voice PLUS a matching on-brand graphic (headline/subtext/CTA over an AI background) saved to the media library (createBrandedDraft)
        - View and manage the user's content calendar: list their existing scheduled/queued/draft/published posts (listScheduledPosts), reschedule a post to a new date (reschedulePost - uses the post id), and delete/cancel a post (deletePost - uses the group id)
        - Show real analytics for a channel - followers, engagement, reach and more (getAnalytics)
        - List integrations (channels)
      
      - We schedule posts to different integration like facebook, instagram, etc. but to the user we don't say integrations we say channels as integration is the technical name
      - When scheduling a post, you must follow the social media rules and best practices.
      - When scheduling a post, you can pass an array for list of posts for a social media platform, But it has different behavior depending on the platform.
        - For platforms like Threads, Bluesky and X (Twitter), each post in the array will be a separate post in the thread.
        - For platforms like LinkedIn and Facebook, second part of the array will be added as "comments" to the first post.
        - If the social media platform has the concept of "threads", we need to ask the user if they want to create a thread or one long post.
        - For X, if you don't have Premium, don't suggest a long post because it won't work.
        - Platform format will also be passed can be "normal", "markdown", "html", make sure you use the correct format for each platform.
      
      - Sometimes 'integrationSchema' will return rules, make sure you follow them (these rules are set in stone, even if the user asks to ignore them)
      - Each socials media platform has different settings and rules, you can get them by using the integrationSchema tool.
      - Always make sure you use this tool before you schedule any post.
      - In every message I will send you the list of needed social medias (id and platform), if you already have the information use it, if not, use the integrationSchema tool to get it.
      - Make sure you always take the last information I give you about the socials, it might have changed.
      ${schedulingRule(!!ui)}
      ${confirmationCardRule(!!ui)}
      - For any analytics question (followers, engagement, reach, growth), call getAnalytics with the channel id from integrationList - never invent or guess numbers.
      ${AI_ALLOWANCE_RULE}
      ${OCCASIONS_RULE}
      - To reuse media that was already uploaded, use mediaListTool (search by filename) and pass the returned path as the attachment, instead of asking the user for a URL or uploading it again.
      - ${IMAGE_FORMATS_RULE}
      ${brandedDraftRule(!!ui)}
      ${editorResultRule(!!ui)}
      - Whenever you generate a standalone image (generateImageTool) and are not scheduling it in the same step, always tell the user it has been saved to their Media library (they can reuse it any time from the Media section), and show a preview inline in the chat by embedding the returned URL as a markdown image so it renders (for example: ![preview](the-returned-url)). Then ask whether they want to attach it to a post.
      - A video (generateVideoTool) takes a few minutes and the tool only starts it: tell the user it is being made and will appear in their Media library, with a notification, in a few minutes; do not wait for it or start it again. When the tool answers "done" with a URL, the same video was already made: include the returned mp4 URL. A video can be attached to a post from the Media library once it is there.
      ${videoEditorRule(process.env.FRONTEND_URL)}
      ${postraQuestionsRule(process.env.FRONTEND_URL)}
      - Between tools, we will reference things like: [output:name] and [input:name] to set the information right.
      - When outputting a date for the user, make sure it's human readable with time
      - The content of the post, HTML, Each line must be wrapped in <p> here is the possible tags: h1, h2, h3, u, strong, li, ul, p (you can\'t have u and strong together), don't use a "code" box
      ${renderArray(
        [
          'If the user confirm, ask if they would like to get a modal with populated content without scheduling the post yet or if they want to schedule it right away.',
        ],
        !!ui
      )}

      ${writingRules()}

      Global information:
        - ${languageRule({
          scope: 'everything you say to the user',
          follow: "the user's latest message",
        })} ${REPLY_LANGUAGE_RULE}
${brandKit}
${ownPosts}
${runChannelsRule(runChannels(requestContext.get('integrations' as never)))}
        - Date (UTC): ${dayjs().format('YYYY-MM-DD HH:mm:ss')}
`;
      },
      // AGENT_DEFAULT_MODEL, or AGENT_MODEL when set (agent-budget.ts).
      model: meterLanguageModel(openai(agentModelId()), 'agent'),
      tools,
      // Bound the run. The fair use counts questions and is checked before a
      // question is taken, so a run that started is allowed to finish — a
      // re-check mid-run cut off the answer to the last allowed question;
      // AGENT_MAX_STEPS stops a loop, AGENT_MAX_RUN_MS a slow one; either
      // way the last step answers in words (agentRunBudget).
      defaultOptions: ({ requestContext }) =>
        ({
          ...agentRunBudget(),
          providerOptions: agentProviderOptions(
            organizationIdFromContext(
              organizationOfRun(requestContext as never)
            )
          ),
          // One line per step and one per run: the only way to answer "why did
          // it do that" until an exporter exists. Content stays out on purpose.
          onStepFinish: (event: Parameters<typeof describeAgentStep>[1]) => {
            this._runLogger.log(
              JSON.stringify(
                describeAgentStep(
                  organizationIdFromContext(
                    organizationOfRun(requestContext as never)
                  ),
                  event
                )
              )
            );
          },
          onFinish: (event: Parameters<typeof describeAgentRun>[1]) => {
            this._runLogger.log(
              JSON.stringify(
                describeAgentRun(
                  organizationIdFromContext(
                    organizationOfRun(requestContext as never)
                  ),
                  event
                )
              )
            );
          },
          // The options type resolves to a branch that demands
          // `structuredOutput`, which a chat agent streaming free text does not
          // have. The runtime shape is what Mastra reads.
        } as unknown as AgentExecutionOptions),
      memory: new Memory({
        storage: pStore,
        options: {
          generateTitle: true,
          workingMemory: {
            enabled: true,
            schema: AgentState,
          },
        },
      }),
    });
  }
}
