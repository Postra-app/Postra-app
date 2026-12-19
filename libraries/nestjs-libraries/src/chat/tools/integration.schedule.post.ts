import { IMAGE_FORMATS_RULE } from '@gitroom/nestjs-libraries/upload/postable.image';
import { sanitizePostContent } from '@gitroom/helpers/utils/sanitize.post.content';
import { AgentToolInterface } from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { Injectable } from '@nestjs/common';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { AllProvidersSettings } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/all.providers.settings';
import { Integration } from '@prisma/client';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';
import { SubscriptionException } from '@gitroom/nestjs-libraries/services/auth/permission.exception.class';

const POSTS_USED_UP =
  'This plan has used all of its posts for this month. The post can still be saved as a draft.';
import {
  ValidUrlExtension,
  ValidUrlPath,
} from '@gitroom/helpers/utils/valid.url.path';

const validUrlExtension = new ValidUrlExtension();

// Settings the editor needs but the agent may leave out. `post_type` is
// optional in FacebookDto, so a Facebook post scheduled here was saved
// without it, and retrying it in the web editor failed validation until
// "Post" was picked by hand. A value the agent passes wins.
const DEFAULT_SETTINGS: Record<string, Record<string, unknown>> = {
  facebook: { post_type: 'post' },
  instagram: { post_type: 'post' },
  'instagram-standalone': { post_type: 'post' },
};

export const withDefaultSettings = <T extends object>(
  provider: string,
  settings: T
): T => ({ ...(DEFAULT_SETTINGS[provider] || {}), ...settings } as T);

// The settings the agent passed, as an object. `__type` is not one of them:
// it names the platform, which is the channel's. An agent that sent
// `__type: "post"` replaced it, and the post waited on a publish queue no
// worker reads, still shown as scheduled.
export const settingsFromAgent = (
  pairs: { key: string; value: any }[]
): AllProvidersSettings =>
  (pairs || []).reduce(
    (acc, s) => (s.key === '__type' ? acc : { ...acc, [s.key]: s.value }),
    {} as AllProvidersSettings
  );
const validUrlPath = new ValidUrlPath();

// Same URL validation as MediaDto (valid.url.path) - each attachment must
// point to an allowed upload domain and a supported file extension.
const attachmentUrl = z
  .string()
  .refine((url) => validUrlPath.validate(url, {} as any), {
    message: validUrlPath.defaultMessage({} as any),
  })
  .refine((url) => validUrlExtension.validate(url, {} as any), {
    message: validUrlExtension.defaultMessage({} as any),
  });

// Attachments are either a plain URL string or { path, alt?, thumbnail?,
// thumbnailTimestamp? }, the same per-media fields as the public API: alt
// text (Bluesky, Mastodon, Slack), a cover image for a video (Reddit needs
// one) or the cover frame in milliseconds (Instagram Reels, TikTok).
const attachment = z.union([
  attachmentUrl,
  z.object({
    path: attachmentUrl,
    alt: z.string().optional(),
    thumbnail: attachmentUrl.optional(),
    thumbnailTimestamp: z.number().int().min(0).optional(),
  }),
]);

export type AttachmentInput = z.infer<typeof attachment>;

export const toMedia = (a: AttachmentInput) =>
  typeof a === 'string'
    ? { path: a }
    : {
        path: a.path,
        alt: a.alt,
        thumbnail: a.thumbnail,
        thumbnailTimestamp: a.thumbnailTimestamp,
      };

@Injectable()
export class IntegrationSchedulePostTool implements AgentToolInterface {
  constructor(
    private _postsService: PostsService,
    private _integrationService: IntegrationService,
    private _subscriptionService: SubscriptionService
  ) {}
  name = 'integrationSchedulePostTool';

  run() {
    return createTool({
      id: 'schedulePostTool',
      mcp: {
        annotations: {
          title: 'Schedule Social Media Post',
          readOnlyHint: false,
          // It can publish at once, in public, under the customer's name:
          // a client decides by this hint what to run without asking.
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      description: `
This tool allows you to schedule a post to a social media platform, based on integrationSchema tool.
So for example:

If the user want to post a post to LinkedIn with one comment
- socialPost array length will be one
- postsAndComments array length will be two (one for the post, one for the comment)

If the user want to post 20 posts for facebook each in individual days without comments
- socialPost array length will be 20
- postsAndComments array length will be one

If the tools return errors, you would need to rerun it with the right parameters, don't ask again, just run it
`,
      inputSchema: z.object({
        socialPost: z
          .array(
            z.object({
              integrationId: z
                .string()
                .describe('The id of the integration (not internal id)'),
              isPremium: z
                .boolean()
                .describe(
                  "If the integration is X, return if it's premium or not"
                ),
              date: z.string().describe('The date of the post in UTC time'),
              shortLink: z
                .boolean()
                .describe(
                  'If the post has a link inside, we can ask the user if they want to add a short link'
                ),
              type: z
                .enum(['draft', 'schedule', 'now'])
                .describe(
                  'The type of the post, if we pass now, we should pass the current date also'
                ),
              postsAndComments: z
                .array(
                  z.object({
                    content: z
                      .string()
                      // No platform takes more; megabytes of markup stalled
                      // the patterns that read a post back.
                      .max(100_000)
                      .describe(
                        "The content of the post, HTML, Each line must be wrapped in <p> here is the possible tags: h1, h2, h3, u, strong, li, ul, p (you can't have u and strong together)"
                      ),
                    attachments: z
                      .array(attachment)
                      .describe(
                        'The media of the post: either an uploaded media URL string, or { path, alt?, thumbnail?, thumbnailTimestamp? } where path is the uploaded media URL, alt is its alt text, thumbnail is the URL of an uploaded jpeg/png (from uploadFromUrlTool) used as the video cover, and thumbnailTimestamp is the video frame to use as the cover, in milliseconds. ' +
                          IMAGE_FORMATS_RULE
                      ),
                  })
                )
                .describe(
                  'first item is the post, every other item is the comments'
                ),
              settings: z
                .array(
                  z.object({
                    key: z
                      .string()
                      .describe('Name of the settings key to pass'),
                    value: z
                      .any()
                      .describe(
                        'Value of the key, always prefer the id then label if possible. When the settings schema says a field is an id, pass the id returned by the channel tools, never the display label'
                      ),
                  })
                )
                .describe(
                  'This relies on the integrationSchema tool to get the settings [input:settings]'
                ),
            })
          )
          .describe('Individual post'),
      }),
      // A refusal is { errors }, alone or beside the posts already saved.
      // The schema took only { output }, so every refusal reached the agent
      // as an output validation error with the refusal inside it.
      outputSchema: z.object({
        output: z
          .array(
            z.object({
              postId: z.string(),
              integration: z.string(),
            })
          )
          .optional(),
        errors: z.string().optional(),
      }),
      execute: async (inputData, context) => {
        checkAuth(inputData, context);
        const organization = JSON.parse(
          (context?.requestContext as any)?.get('organization') as string
        );
        const organizationId = organization.id;
        const finalOutput = [];

        // The dashboard and public API enforce the plan's monthly post cap
        // through CheckPolicies; the agent creates posts directly, so it has
        // to ask the same question. Drafts do not count towards the cap.
        // Every post and comment of the batch counts: the check was one
        // `count >= limit` for a batch of any size.
        // Each against the billing month it is published in.
        const counted = inputData.socialPost
          .filter((p: { type: string }) => p.type !== 'draft')
          .flatMap(
            (p: {
              postsAndComments?: unknown[];
              date?: string;
              type: string;
            }) =>
              Array.from(
                { length: Math.max(1, p.postsAndComments?.length || 0) },
                () => ({ date: p.type === 'now' ? undefined : p.date })
              )
          );
        if (
          counted.length &&
          (await this.postLimitReached(
            organizationId,
            organization.createdAt,
            counted
          ))
        ) {
          return { errors: POSTS_USED_UP };
        }
        const cap = await this.postCap(organizationId, organization.createdAt);

        const integrations = {} as Record<string, Integration>;
        for (const platform of inputData.socialPost) {
          integrations[platform.integrationId] =
            await this._integrationService.getIntegrationById(
              organizationId,
              platform.integrationId
            );

          // Same server-side validation as the dashboard / public API
          // (settings DTO + media checkValidity + empty / too-long content).
          const settings = withDefaultSettings(
            integrations[platform.integrationId]?.providerIdentifier || '',
            settingsFromAgent(platform.settings)
          );

          const [validation] = await this._postsService.validatePosts(
            organizationId,
            [
              {
                integration: { id: platform.integrationId },
                settings,
                value: platform.postsAndComments.map((p: any) => ({
                  content: sanitizePostContent(p.content),
                  image: (p.attachments || []).map(toMedia),
                })),
              },
            ]
          );

          if (validation.emptyContent) {
            return {
              errors: `${validation.name}: Your post should have at least one character or one image.`,
            };
          }

          // A draft too: no post can hold more files than this.
          if (validation.tooManyMedia) {
            return {
              errors: `${validation.name}: ${validation.errors}, please fix it, and try integrationSchedulePostTool again.`,
            };
          }

          if (platform.type !== 'draft') {
            if (!validation.valid) {
              return {
                errors: `${validation.name}: ${
                  validation.settingsError || 'Please fix your settings'
                }, please fix it, and try integrationSchedulePostTool again.`,
              };
            }

            if (validation.errors !== true) {
              return {
                errors: `${validation.name}: ${validation.errors}, please fix it, and try integrationSchedulePostTool again.`,
              };
            }

            if (validation.tooLong) {
              return {
                errors: `${validation.name}: The maximum characters is ${validation.maximumCharacters}, please fix it, and try integrationSchedulePostTool again.`,
              };
            }
          }
        }

        for (const post of inputData.socialPost) {
          const integration = integrations[post.integrationId];

          if (!integration) {
            throw new Error('Integration not found');
          }

          // Counted again as each post is written, behind the organisation's
          // lock: the check above alone let saves at once past the cap.
          let output: Awaited<ReturnType<PostsService['createPost']>>;
          try {
            output = await this._postsService.createPost(
              organizationId,
              {
                date: post.date,
                type: post.type as 'draft' | 'schedule' | 'now',
                shortLink: post.shortLink,
                tags: [],
                posts: [
                  {
                    integration,
                    group: makeId(10),
                    settings: withDefaultSettings(
                      integration.providerIdentifier,
                      {
                        ...settingsFromAgent(post.settings),
                        __type: integration.providerIdentifier,
                      } as AllProvidersSettings
                    ),
                    value: post.postsAndComments.map((p: any) => ({
                      content: sanitizePostContent(p.content),
                      id: makeId(10),
                      delay: 0,
                      image: (p.attachments || []).map(
                        (a: AttachmentInput) => ({
                          id: makeId(10),
                          ...toMedia(a),
                        })
                      ),
                    })),
                  },
                ],
              },
              'MCP',
              cap
            );
          } catch (err) {
            if (err instanceof SubscriptionException) {
              return { output: finalOutput, errors: POSTS_USED_UP };
            }
            throw err;
          }
          finalOutput.push(...output);
        }

        return {
          output: finalOutput,
        };
      },
    });
  }

  private async postLimitReached(
    orgId: string,
    orgCreatedAt: string,
    posts: { date?: string }[]
  ) {
    const cap = await this.postCap(orgId, orgCreatedAt);
    return (
      !!cap &&
      this._postsService.postCapReached(orgId, cap.anchor, cap.limit, posts)
    );
  }

  private postCap(orgId: string, orgCreatedAt: string) {
    return this._subscriptionService.postCap(orgId, orgCreatedAt);
  }
}
