import {
  signWebhookBody,
  WEBHOOK_ID_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
} from '@gitroom/nestjs-libraries/dtos/webhooks/webhook.signature';
import { Injectable, Logger } from '@nestjs/common';
import {
  afterPublishing,
  markPublishing,
  withHeartbeat,
} from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';
import {
  Activity,
  ActivityMethod,
  TemporalService,
} from 'nestjs-temporal-core';
import {
  isPublishQueue,
  publishQueueOf,
} from '@gitroom/nestjs-libraries/temporal/publish.queue';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import {
  NotificationService,
  NotificationType,
} from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { Integration, Post, Prisma, State } from '@prisma/client';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import {
  AuthTokenDetails,
  PostResponse,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { commentAccessForNow } from '@gitroom/nestjs-libraries/integrations/comment.access';
import { BadBody } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import {
  canPostComments,
  commentSupport,
} from '@gitroom/nestjs-libraries/integrations/social/comment.capability';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { timer } from '@gitroom/helpers/utils/timer';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { TypedSearchAttributes } from '@temporalio/common';
import {
  organizationId,
  postId as postIdSearchParam,
} from '@gitroom/nestjs-libraries/temporal/temporal.search.attribute';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { randomUUID } from 'node:crypto';
import { fetch } from 'undici';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { ssrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';

function isPrivateIp(ip: string): boolean {
  if (ip.includes(':')) {
    const v6 = ip.toLowerCase();
    if (v6.startsWith('::ffff:')) return isPrivateIp(v6.slice(7));
    return (
      v6 === '::1' ||
      v6 === '::' ||
      /^f[cd]/.test(v6) ||
      v6.startsWith('fe80')
    );
  }
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

// Webhook URLs are user-supplied — without this check a webhook pointed at the
// VPC (Temporal UI, Redis, IMDS) turns every published post into an internal
// request proxy.
async function assertPublicWebhookUrl(raw: string) {
  const url = new URL(raw);
  // https only: an http webhook can be MITM'd and the DTO validator
  // (IsSafeWebhookUrl) never allowed it in the first place.
  if (url.protocol !== 'https:') {
    throw new Error(`webhook protocol not allowed: ${url.protocol}`);
  }
  const address = isIP(url.hostname)
    ? url.hostname
    : (await lookup(url.hostname)).address;
  if (isPrivateIp(address)) {
    throw new Error(`webhook resolves to a private address: ${url.hostname}`);
  }
}

// Drops fields the workflow and downstream activities never read — biggest wins are `error` (grows per retry) and `childrenPost` (Prisma side-loads it on every recursive row).
function slimPost(post: any) {
  if (!post) return post;
  const {
    error,
    childrenPost,
    tags,
    description,
    title,
    submittedForOrderId,
    submittedForOrganizationId,
    submittedForOrder,
    submittedForOrganization,
    lastMessageId,
    parentPostId,
    approvedSubmitForOrder,
    deletedAt,
    createdAt,
    updatedAt,
    payoutProblems,
    comments,
    errors,
    ...rest
  } = post;
  return rest;
}

// The channel as a workflow may hold it: what it decides by and the names it
// puts in a notification. Everything a workflow holds is written to Temporal's
// history, so no tokens.
function channelForWorkflow(integration?: Integration | null) {
  if (!integration) return null;
  const {
    id,
    name,
    customName,
    organizationId,
    providerIdentifier,
    disabled,
    refreshNeeded,
  } = integration;
  return {
    id,
    name,
    customName,
    organizationId,
    providerIdentifier,
    disabled,
    refreshNeeded,
  };
}

const CHANNEL_REMOVED = 'This channel is no longer connected to Postra.';

// What the customer reads on a post to a channel whose page was never picked.
export const PAGE_NOT_SELECTED =
  "This channel isn't fully connected yet: no page was chosen. Open Channels, finish connecting it and pick the page to post to, then try again.";

// A publish activity waits for a free worker slot for seconds, minutes when a
// platform's queue is busy. Past this, with no worker having taken it at
// all, nobody is reading its queue.
export const NEVER_PICKED_UP_MS = 15 * 60_000;

@Injectable()
@Activity()
export class PostActivity {
  private readonly _logger = new Logger(PostActivity.name);
  constructor(
    private _postService: PostsService,
    private _notificationService: NotificationService,
    private _integrationManager: IntegrationManager,
    private _integrationService: IntegrationService,
    private _refreshIntegrationService: RefreshIntegrationService,
    private _webhookService: WebhooksService,
    private _temporalService: TemporalService,
    private _subscriptionService: SubscriptionService
  ) {}

  @ActivityMethod()
  async getIntegrationById(orgId: string, id: string) {
    return this._integrationService.getIntegrationById(orgId, id);
  }

  // Despite the name, this looks back 2 days, not 3 hours (the window is in
  // PostsRepository). Do not rename it: the activity name is recorded in the
  // history of running missingPostWorkflow executions, and a rename breaks
  // their replay.
  @ActivityMethod()
  async searchForMissingThreeHoursPosts() {
    const list = await this._postService.searchForMissingThreeHoursPosts();
    for (const post of list) {
      // The list is loaded once and can be long: a post published (or
      // deleted) since then would start a new run, and the workflow marks a
      // post that is no longer in QUEUE as ERROR "Already posted"
      // (upstream 7b18262a1, 7d69dfe88).
      const current = await this._postService.getCurrentState(post.id);
      if (current?.state !== 'QUEUE') {
        continue;
      }
      const queue = publishQueueOf(post.integration.providerIdentifier);
      if (!isPublishQueue(queue)) {
        Logger.error(
          `Post ${post.id} is overdue and its channel has no publish queue ("${queue}")`,
          'MissingPostSweep'
        );
        continue;
      }
      const workflowId = `post_${post.id}`;
      const run = {
        workflowId,
        taskQueue: 'main',
        args: [
          {
            taskQueue: queue,
            postId: post.id,
            organizationId: post.organizationId,
          },
        ] as [{ taskQueue: string; postId: string; organizationId: string }],
        typedSearchAttributes: new TypedSearchAttributes([
          {
            key: postIdSearchParam,
            value: post.id,
          },
          {
            key: organizationId,
            value: post.organizationId,
          },
        ]),
      };
      const workflow = this._temporalService.client.getRawClient().workflow;
      // A run whose activity no worker took is not woken by a signal: it
      // keeps waiting where it is. It gets a fresh run on the channel's queue
      // instead. Nothing of it reached the platform, since it never started;
      // should a worker take it at this very moment, the publish lock in
      // postSocial makes the new run wait and return the saved release.
      if (await this.neverPickedUp(workflowId)) {
        Logger.error(
          `Post ${post.id} is overdue: no worker took its activity for ${
            NEVER_PICKED_UP_MS / 60_000
          } minutes; started again on "${queue}"`,
          'MissingPostSweep'
        );
        await workflow.start('postWorkflowV110', {
          ...run,
          workflowIdConflictPolicy: 'TERMINATE_EXISTING',
        });
        continue;
      }
      await workflow.signalWithStart('postWorkflowV110', {
        ...run,
        signal: 'poke',
        workflowIdConflictPolicy: 'USE_EXISTING',
        signalArgs: [],
      });
    }
  }

  // Whether the running workflow has an activity that was scheduled long ago
  // and never started: its task queue has no worker (a queue name that is
  // not a platform's), so retries and timeouts never begin.
  private async neverPickedUp(workflowId: string, now = Date.now()) {
    try {
      const described = await this._temporalService.client
        .getRawClient()
        .workflow.getHandle(workflowId)
        .describe();
      if (described.status.name !== 'RUNNING') {
        return false;
      }
      return (described.raw.pendingActivities || []).some(
        (activity) =>
          // PENDING_ACTIVITY_STATE_SCHEDULED
          activity.state === 1 &&
          !activity.lastStartedTime &&
          now - Number(activity.scheduledTime?.seconds || 0) * 1000 >
            NEVER_PICKED_UP_MS
      );
    } catch (err) {
      // No such workflow (it is started below), or Temporal did not answer.
      return false;
    }
  }

  // A token that died (a password change, access removed) was found only when
  // someone opened the channel list or a post failed. Hourly, from the
  // missing-post sweep: the channels of every organisation with a post due in
  // the next 6 hours. checkIntegrationsHealth flags a dead channel and emails
  // "reconnect" once, and caches each channel for 30 minutes. Stops at the
  // deadline so a slow platform cannot hold the sweep; the rest wait an hour.
  // One organisation gets at most `perOrganisationMs`: a platform that never
  // answers would otherwise keep every organisation after it unchecked, hour
  // after hour.
  @ActivityMethod()
  async checkChannelsBeforePosting(
    deadlineMs = 4 * 60_000,
    perOrganisationMs = 45_000
  ) {
    const until = Date.now() + deadlineMs;
    const orgs = await this._postService.organizationsWithPostsDueSoon(6);
    for (const org of orgs) {
      const left = until - Date.now();
      if (left <= 0) break;
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          this._integrationService.checkIntegrationsHealth(org),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, Math.min(left, perOrganisationMs));
          }),
        ]);
      } catch (err) {
        // One organisation (or platform) failing does not skip the rest.
      } finally {
        clearTimeout(timer);
      }
    }
  }

  // A post can stop being publishable after it was scheduled: a rule we have
  // learned since, or an account that lost something. The customer heard it
  // when the post was due. Hourly, for posts due in 20 to 24 hours: late
  // enough to matter, early enough to fix. Each version of a post is checked
  // once, so an edit is checked again and nobody is told twice.
  @ActivityMethod()
  async checkPostsBeforePosting(deadlineMs = 4 * 60_000) {
    const now = Date.now();
    const posts = await this._postService.queuedPostsDueBetween(
      new Date(now + 20 * 3600_000),
      new Date(now + 24 * 3600_000)
    );
    let told = 0;
    for (const post of posts) {
      if (Date.now() - now >= deadlineMs) break;
      const key = `post-check:${post.id}:${post.updatedAt.getTime()}`;
      try {
        // Short until there is an answer: a check cut off by the activity's
        // timeout must not silence the post for good.
        if (!(await ioRedis.set(key, '1', 'EX', 600, 'NX'))) continue;
        const problem = await this._postService.problemOfScheduledPost(
          post.organizationId,
          post.id
        );
        if (problem === 'unknown') {
          await ioRedis.del(key);
          continue;
        }
        await ioRedis.set(key, '1', 'EX', 2 * 86_400);
        if (!problem) continue;
        // Without a plan nothing goes out, and that has its own notice.
        if (
          process.env.STRIPE_SECRET_KEY &&
          !(await this._subscriptionService.getSubscription(
            post.organizationId
          ))
        ) {
          continue;
        }
        await this._notificationService.inAppNotification(
          post.organizationId,
          'Your post for tomorrow needs a change',
          `Your post for tomorrow needs a change: ${problem.channel}: ${problem.reason}. Fix it now and it will go out on time.`,
          true,
          true,
          'fail',
          undefined,
          post.id
        );
        told++;
      } catch (err) {
        // One post failing its check does not skip the rest; next hour again.
        try {
          await ioRedis.del(key);
        } catch {
          // Redis is down: the claim expires by itself.
        }
      }
    }
    if (told) {
      Logger.log(`${told} of ${posts.length} posts need a change`, 'PostCheck');
    }
    return { posts: posts.length, told };
  }

  @ActivityMethod()
  async updatePost(
    id: string,
    postId: string,
    releaseURL: string,
    orgId?: string
  ) {
    await this._postService.updatePost(id, postId, releaseURL, orgId);
  }

  @ActivityMethod()
  async clearReleases(orgId: string, ids: string[]) {
    await this._postService.clearReleases(orgId, ids);
  }

  @ActivityMethod()
  async getPost(orgId: string, postId: string) {
    if (process.env.STRIPE_SECRET_KEY) {
      const subscription = await this._subscriptionService.getSubscription(
        orgId
      );
      if (!subscription) {
        return false;
      }
    }
    const post = await this._postService.getPostById(postId, orgId);
    // `!post`, not `post.deletedAt`. getPostById is a findUnique whose where
    // clause already carries `deletedAt: null` and the organization id, so it
    // answers null for a post that was deleted, or that belongs to somebody
    // else — and `post.deletedAt` on null threw an unhandled TypeError inside
    // the activity. The workflow right above this already has the correct
    // guard (`if (!firstPost) changeState('ERROR', 'No Post')`), and it could
    // never be reached: Temporal retried a throwing activity instead of taking
    // the path written for exactly this case. The old condition was also dead
    // by construction — a non-null row here always has deletedAt null.
    if (!post) {
      return false;
    }

    return post;
  }

  // A post that came due after its organisation's plan ended (a trial
  // without a card that ran out, a cancelled plan): marked not sent with the
  // reason, and the customer told, by mail too, grouped with the day's other
  // mails. True when that is what happened; false when the plan is there and
  // the post is simply gone.
  @ActivityMethod()
  async notSentWithoutPlan(orgId: string, postId: string) {
    if (!process.env.STRIPE_SECRET_KEY) {
      return false;
    }
    if (await this._subscriptionService.getSubscription(orgId)) {
      return false;
    }
    const post = await this._postService.getPostById(postId, orgId);
    if (!post) {
      return false;
    }
    await this._postService.changeState(
      postId,
      'ERROR',
      'Not sent: your Postra plan is not active. Choose a plan in Billing, then publish this post again.'
    );
    await this._notificationService.inAppNotification(
      orgId,
      'A scheduled post was not sent',
      `A post you scheduled was not sent because your Postra plan is not active: your free trial has ended or your plan was cancelled. The post is saved. Choose a plan in Billing (${process.env.FRONTEND_URL}/billing), then open the post and publish it again.`,
      true,
      true,
      'info',
      undefined,
      postId
    );
    return true;
  }

  @ActivityMethod()
  async getPostsList(orgId: string, postId: string) {
    if (process.env.STRIPE_SECRET_KEY) {
      const subscription = await this._subscriptionService.getSubscription(
        orgId
      );
      if (!subscription) {
        return [];
      }
    }

    const getPosts = await this._postService.getPostsRecursively(
      postId,
      true,
      orgId
    );
    if (!getPosts || getPosts.length === 0 || getPosts[0].parentPostId) {
      return [];
    }

    return getPosts.map(slimPost);
  }

  // The activities of postWorkflowV110. They take the channel's id, read its
  // row here and return nothing secret, so neither the tokens nor their
  // encrypted form reach the workflow's history. The ones above and below
  // that take a whole Integration serve the runs of older versions.
  @ActivityMethod()
  async getPostToPublish(orgId: string, postId: string) {
    const post = await this.getPost(orgId, postId);
    if (!post) {
      return false;
    }
    return {
      ...slimPost(post),
      integration: channelForWorkflow(post.integration),
    };
  }

  @ActivityMethod()
  async getPostsToPublish(orgId: string, postId: string) {
    return (await this.getPostsList(orgId, postId)).map((post) => ({
      ...post,
      integration: channelForWorkflow(post.integration),
    }));
  }

  @ActivityMethod()
  async isCommentableById(orgId: string, integrationId: string) {
    const integration = await this.getIntegrationById(orgId, integrationId);
    return !!integration && this.isCommentable(integration);
  }

  @ActivityMethod()
  async commentSupportById(orgId: string, integrationId: string) {
    const integration = await this.getIntegrationById(orgId, integrationId);
    return integration ? this.commentSupport(integration) : 'not_granted';
  }

  @ActivityMethod()
  async postSocialById(orgId: string, integrationId: string, posts: Post[]) {
    return withHeartbeat(async () =>
      this.postSocialBody(
        await this.channelWithLiveToken(orgId, integrationId),
        posts
      )
    );
  }

  @ActivityMethod()
  async postCommentById(
    orgId: string,
    integrationId: string,
    postId: string,
    lastPostId: string | undefined,
    posts: Post[]
  ) {
    return withHeartbeat(async () =>
      this.postCommentBody(
        postId,
        lastPostId,
        await this.channelWithLiveToken(orgId, integrationId),
        posts
      )
    );
  }

  @ActivityMethod()
  async globalPlugsById(
    orgId: string,
    integrationId: string
  ): ReturnType<PostActivity['globalPlugs']> {
    const integration = await this.getIntegrationById(orgId, integrationId);
    return integration ? this.globalPlugs(integration) : [];
  }

  @ActivityMethod()
  async internalPlugsById(
    orgId: string,
    integrationId: string,
    settings: any
  ): ReturnType<PostActivity['internalPlugs']> {
    const integration = await this.getIntegrationById(orgId, integrationId);
    return integration ? this.internalPlugs(integration, settings) : [];
  }

  // The new token is stored by the refresh; whoever needs it reads it there.
  @ActivityMethod()
  async refreshTokenById(orgId: string, integrationId: string, cause: string) {
    const integration = await this.getIntegrationById(orgId, integrationId);
    const refresh =
      !!integration && (await this.refreshTokenWithCause(integration, cause));
    return { refreshed: !!refresh && !!refresh.accessToken };
  }

  // A provider without refreshCron (TikTok stores its token for 23 hours,
  // YouTube and Google Business for an hour) was refreshed only after the
  // platform refused the token: a channel posting
  // every morning got a 401 every morning, then a refresh and a second pass,
  // with no margin left if the refresh failed in that minute.
  // When the stored expiry has passed, refresh before publishing. A failed
  // refresh here changes nothing for the post: the 401 path still runs and
  // tells the customer if the channel needs a reconnect.
  private async channelWithLiveToken(orgId: string, integrationId: string) {
    const integration = await this.channelToPublishOn(orgId, integrationId);
    const provider = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );
    const expired =
      !!integration.tokenExpiration &&
      new Date(integration.tokenExpiration).getTime() <= Date.now();
    if (
      !expired ||
      !integration.refreshToken ||
      integration.refreshNeeded ||
      integration.inBetweenSteps ||
      !provider?.refreshBeforePublish
    ) {
      return integration;
    }
    try {
      const refreshed = await this._refreshIntegrationService.refresh(
        integration,
        'expired before publishing'
      );
      if (!refreshed || !refreshed.accessToken) {
        return integration;
      }
      if (provider.refreshWait) {
        await timer(10000);
      }
      return (await this.getIntegrationById(orgId, integrationId)) || integration;
    } catch (err) {
      this._logger.warn(
        `[publish] early refresh of ${integration.providerIdentifier} ${integration.id} failed: ${
          (err as Error)?.message || err
        }`
      );
      return integration;
    }
  }

  private async channelToPublishOn(orgId: string, integrationId: string) {
    const integration = await this.getIntegrationById(orgId, integrationId);
    if (!integration) {
      throw new BadBody('', '{}', '{}', CHANNEL_REMOVED);
    }
    return integration;
  }

  @ActivityMethod()
  async isCommentable(integration: Integration) {
    const getIntegration = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    return canPostComments(getIntegration, integration);
  }

  // Why a channel can't take comments: no comment API on the platform at all,
  // or a permission it hasn't granted. The user is told different things.
  @ActivityMethod()
  async commentSupport(integration: Integration) {
    return commentSupport(
      this._integrationManager.getSocialIntegration(
        integration.providerIdentifier
      ),
      integration
    );
  }

  @ActivityMethod()
  async postComment(
    postId: string,
    lastPostId: string | undefined,
    integration: Integration,
    posts: Post[]
  ) {
    return withHeartbeat(() =>
      this.postCommentBody(postId, lastPostId, integration, posts)
    );
  }

  private async postCommentBody(
    postId: string,
    lastPostId: string | undefined,
    integration: Integration,
    posts: Post[]
  ) {
    integration.token = AuthService.decryptIntegrationToken(integration.token);
    if (integration.refreshToken) {
      integration.refreshToken = AuthService.decryptIntegrationToken(
        integration.refreshToken
      );
    }

    const getIntegration = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    // Same idempotency guard as postSocial: comments are their own Post rows,
    // and a retry after the platform accepted one must not post it again.
    const fresh = await Promise.all(
      (posts || []).map((p) =>
        this._postService.getPostById(p.id, integration.organizationId)
      )
    );
    if (fresh.length && fresh.every((p) => p?.releaseId)) {
      this._logger.log(
        `[postComment] already published, skipping republish provider=${
          integration.providerIdentifier
        } posts=${fresh.map((p) => `${p!.id}:${p!.releaseId}`).join(',')}`
      );
      return fresh.map((p) => ({
        id: p!.id,
        postId: p!.releaseId!,
        releaseURL: p!.releaseURL || '',
        status: 'posted',
      }));
    }

    const newPosts = await this._postService.updateTags(
      integration.organizationId,
      posts
    );

    const items = await Promise.all(
      (newPosts || []).map(async (p) => ({
        id: p.id,
        message: stripHtmlValidation(
          getIntegration.editor,
          p.content,
          true,
          false,
          !/<\/?[a-z][\s\S]*>/i.test(p.content),
          getIntegration.mentionFormat,
          getIntegration.markdownUnderline
        ),
        settings: JSON.parse(p.settings || '{}'),
        media: await this._postService.updateMedia(
          integration.organizationId,
          p.id,
          JSON.parse(p.image || '[]'),
          getIntegration?.acceptedImages,
          getIntegration?.maxImageSize
        ),
      }))
    );

    // A provider whose comments use an access of their own (TikTok).
    await commentAccessForNow(
      this._integrationService,
      getIntegration,
      integration
    );

    // From here the platform may receive the comment (see temporal.heartbeat.ts).
    markPublishing(`${integration.providerIdentifier} comment`);
    let comments: PostResponse[];
    try {
      comments = await getIntegration.comment(
        integration.internalId,
        postId,
        lastPostId,
        integration.token,
        items,
        integration
      );
    } catch (err) {
      throw afterPublishing(err);
    }

    // Persist immediately for the same reason as postSocial above.
    for (const response of comments || []) {
      if (response?.id && response?.postId) {
        try {
          await this._postService.updatePost(
            response.id,
            response.postId,
            response.releaseURL || '',
            integration.organizationId
          );
        } catch (err) {
          this._logger.error(
            `[postComment] failed to persist release for post=${response.id}: ${
              (err as Error)?.message ?? err
            }`
          );
        }
      }
    }

    // The post itself still has the temporary id it was published with:
    // give it the public id and link the comment found.
    const parentRelease = (comments || []).find((r) => r?.parentRelease)
      ?.parentRelease;
    // The workflow passes slimmed posts without parentPostId (slimPost), so
    // the thread is read from the database: up from this comment to the post.
    const parentId = fresh[0]?.parentPostId ?? posts?.[0]?.parentPostId;
    if (parentRelease && parentId) {
      try {
        let parent = await this._postService.getPostById(
          parentId,
          integration.organizationId
        );
        for (let hop = 0; parent?.parentPostId && hop < 50; hop++) {
          parent = await this._postService.getPostById(
            parent.parentPostId,
            integration.organizationId
          );
        }
        if (parent && !parent.parentPostId && parent.releaseId === postId) {
          await this._postService.updateResolvedRelease(
            parent.id,
            integration.organizationId,
            parentRelease.postId,
            parentRelease.releaseURL
          );
        }
      } catch (err) {
        this._logger.error(
          `[postComment] failed to update the post's release for post=${parentId}: ${
            (err as Error)?.message ?? err
          }`
        );
      }
    }

    return comments;
  }

  @ActivityMethod()
  async postSocial(integration: Integration, posts: Post[]) {
    return withHeartbeat(() => this.postSocialBody(integration, posts));
  }

  private async postSocialBody(integration: Integration, posts: Post[]) {
    // No page was picked when the channel was connected, so the platform
    // would reject the post. Thrown as BadBody so every workflow version
    // already running fails the post with this message (upstream 32a6d0e64).
    if (this._integrationService.needsPageSelection(integration)) {
      throw new BadBody(
        integration.providerIdentifier,
        JSON.stringify({}),
        Buffer.from('{}'),
        PAGE_NOT_SELECTED
      );
    }

    integration.token = AuthService.decryptIntegrationToken(integration.token);
    if (integration.refreshToken) {
      integration.refreshToken = AuthService.decryptIntegrationToken(
        integration.refreshToken
      );
    }

    if (process.env.STRIPE_SECRET_KEY) {
      const subscription = await this._subscriptionService.getSubscription(
        integration.organizationId
      );

      if (!subscription) {
        throw new Error('No active subscription found for this organization.');
      }
    }

    const getIntegration = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    // One run publishes a post at a time. Rescheduling a post while it was
    // going out terminated its workflow and started another, which found no
    // saved release yet and published it again. The second run
    // waits for the regular retry, by which time the first has saved the
    // release and the guard below returns it.
    // The lock is short and kept alive while this run works, so a worker
    // that dies mid-publish frees it before the next retry comes round.
    const lockKey = `publishing:${posts?.[0]?.id}`;
    const owner = randomUUID();
    if ((await ioRedis.set(lockKey, owner, 'EX', 90, 'NX')) !== 'OK') {
      throw new Error('This post is being published by another run');
    }
    const keepAlive = setInterval(() => {
      ioRedis.expire(lockKey, 90).catch((): undefined => undefined);
    }, 30_000);
    let postNow: PostResponse[];
    try {
      const outcome = await this.publishOnce(integration, posts, getIntegration);
      if (outcome.alreadyPublished) {
        return outcome.responses;
      }
      postNow = outcome.responses;
    } finally {
      clearInterval(keepAlive);
      if ((await ioRedis.get(lockKey).catch((): null => null)) === owner) {
        await ioRedis.del(lockKey).catch((): undefined => undefined);
      }
    }

    // The post is out. A failure starting the streak reminder must not fail
    // this activity: its retry would publish again (upstream 273c7b50 has
    // the same guard).
    try {
      await this._temporalService.client
        .getRawClient()
        .workflow.start('streakWorkflowV2', {
          args: [{ organizationId: integration.organizationId }],
          workflowId: `streak_${integration.organizationId}`,
          taskQueue: 'main',
          // A running streak checks for newer posts before it ends; killing
          // and restarting it on every publish is what V1 did (273c7b50).
          workflowIdConflictPolicy: 'USE_EXISTING',
          typedSearchAttributes: new TypedSearchAttributes([
            {
              key: organizationId,
              value: integration.organizationId,
            },
          ]),
        });
    } catch (err) {
      this._logger.error(
        `[postSocial] streak reminder not started for org=${
          integration.organizationId
        }: ${(err as Error)?.message ?? err}`
      );
    }

    return postNow;
  }

  /** Guard, publish and record the release; runs under the publishing lock. */
  private async publishOnce(
    integration: Integration,
    posts: Post[],
    getIntegration: ReturnType<IntegrationManager['getSocialIntegration']>
  ): Promise<{ alreadyPublished: boolean; responses: PostResponse[] }> {
    // Idempotency guard (H1, duplicate posts): a retry — a Temporal
    // re-attempt or the workflow's repeat loop — re-runs this activity with
    // posts snapshotted at workflow start. If a previous attempt already got
    // the post accepted by the platform, publishing again creates a public
    // duplicate, so re-read the posts and short-circuit with the saved result.
    const fresh = await Promise.all(
      (posts || []).map((p) =>
        this._postService.getPostById(p.id, integration.organizationId)
      )
    );
    if (fresh.length && fresh.every((p) => p?.releaseId)) {
      this._logger.log(
        `[postSocial] already published, skipping republish provider=${
          integration.providerIdentifier
        } posts=${fresh.map((p) => `${p!.id}:${p!.releaseId}`).join(',')}`
      );
      return {
        alreadyPublished: true,
        responses: fresh.map((p) => ({
          id: p!.id,
          postId: p!.releaseId!,
          releaseURL: p!.releaseURL || '',
          status: 'posted',
        })) as PostResponse[],
      };
    }

    const newPosts = await this._postService.updateTags(
      integration.organizationId,
      posts
    );

    let postNow: PostResponse[];
    try {
      const items = await Promise.all(
        (newPosts || []).map(async (p) => ({
          id: p.id,
          message: stripHtmlValidation(
            getIntegration.editor,
            p.content,
            true,
            false,
            !/<\/?[a-z][\s\S]*>/i.test(p.content),
            getIntegration.mentionFormat,
            getIntegration.markdownUnderline
          ),
          settings: JSON.parse(p.settings || '{}'),
          media: await this._postService.updateMedia(
            integration.organizationId,
            p.id,
            JSON.parse(p.image || '[]'),
            getIntegration?.acceptedImages,
            getIntegration?.maxImageSize
          ),
        }))
      );

      // From here the platform may receive the post (see temporal.heartbeat.ts).
      markPublishing(integration.providerIdentifier);
      postNow = await getIntegration.post(
        integration.internalId,
        integration.token,
        items,
        integration
      );
    } catch (err: any) {
      // Ties the raw API-response log (SocialAbstract.fetch) to a concrete
      // channel and post — Temporal's own failure line only carries workflowId.
      this._logger.error(
        `[postSocial] failed provider=${integration.providerIdentifier} integrationId=${
          integration.id
        } posts=${(newPosts || [])
          .map((p) => p.id)
          .join(',')} error=${err?.message || err}`
      );
      throw afterPublishing(err);
    }

    // Persist the platform's acknowledgement immediately. The workflow's own
    // updatePost is a separate activity that runs later — any failure in
    // between used to land back here on retry and publish a duplicate.
    // A persist failure is swallowed: the publish DID happen, and the
    // workflow's updatePost is the second chance to record it.
    for (const response of postNow || []) {
      if (response?.id && response?.postId) {
        try {
          await this._postService.updatePost(
            response.id,
            response.postId,
            response.releaseURL || '',
            integration.organizationId
          );
        } catch (err) {
          this._logger.error(
            `[postSocial] failed to persist release for post=${response.id}: ${
              (err as Error)?.message ?? err
            }`
          );
        }
      }
    }

    const username = postNow?.find((response) => response?.username)?.username;
    if (username && username !== integration.profile) {
      // Only a label: the post is out, so a failure here must not fail it.
      await this._integrationService
        .updateUsername(integration.id, username)
        .catch((err: unknown) =>
          this._logger.warn(
            `[postSocial] failed to save the new username of channel=${
              integration.id
            }: ${(err as Error)?.message ?? err}`
          )
        );
    }

    return { alreadyPublished: false, responses: postNow };
  }

  @ActivityMethod()
  async inAppNotification(
    orgId: string,
    subject: string,
    message: string,
    sendEmail = false,
    digest = false,
    type: NotificationType = 'success',
    // The post the notification is about, for the phone's push.
    postId?: string
  ) {
    await this._notificationService.inAppNotification(
      orgId,
      subject,
      message,
      sendEmail,
      digest,
      type,
      undefined,
      postId
    );
  }

  @ActivityMethod()
  async globalPlugs(integration: Integration) {
    return this._postService.checkPlugs(
      integration.organizationId,
      integration.providerIdentifier,
      integration.id
    );
  }

  @ActivityMethod()
  async changeState(id: string, state: State, err?: any, body?: any) {
    try {
      await this._postService.changeState(id, state, err, body);
    } catch (e) {
      // P2025: the row is gone. Deleting an account or an organisation takes
      // its posts with it, and a workflow still waiting for one of them woke
      // to mark it "No Post", failed, and was retried until the workflow
      // failed. There is nothing left to mark.
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2025'
      ) {
        Logger.log(
          `post ${id} no longer exists, state ${state} not recorded`,
          PostActivity.name
        );
        return;
      }
      throw e;
    }
  }

  @ActivityMethod()
  async internalPlugs(integration: Integration, settings: any) {
    return this._postService.checkInternalPlug(
      integration,
      integration.organizationId,
      integration.id,
      settings
    );
  }

  @ActivityMethod()
  async sendWebhooks(postId: string, orgId: string, integrationId: string) {
    const webhooks = (
      await this._webhookService.getWebhooksForDelivery(orgId)
    ).filter(
      (f) => {
        return (
          f.integrations.length === 0 ||
          f.integrations.some((i) => i.integration.id === integrationId)
        );
      }
    );

    const post = await this._postService.getPostByForWebhookId(
      postId,
      integrationId
    );
    // Signed with each webhook's secret, so the receiver can check that the
    // request came from Postra and the body is as sent.
    const body = JSON.stringify(post);
    await Promise.all(
      webhooks.map(async (webhook) => {
        try {
          await assertPublicWebhookUrl(webhook.url);
        } catch {
          return;
        }
        // A receiver that is briefly down (429, 5xx, a timeout, a dropped
        // connection) gets the event again; it used to be dropped on the
        // first failure without a word. Each webhook retries on its
        // own, so one slow receiver never sends a duplicate to another.
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            // ssrfSafeDispatcher pins DNS (TOCTOU/rebinding) and redirect:
            // 'error' stops a 302 from bouncing the request into the VPC/IMDS.
            const res = await fetch(webhook.url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                [WEBHOOK_ID_HEADER]: webhook.id,
                // A fresh time on every attempt: a retry is not a replay.
                [WEBHOOK_SIGNATURE_HEADER]: signWebhookBody(
                  webhook.secret,
                  body
                ),
              },
              body,
              dispatcher: ssrfSafeDispatcher,
              redirect: 'error',
              signal: AbortSignal.timeout(5000),
            });
            if (res.status !== 429 && res.status < 500) {
              return;
            }
          } catch {
            // network error or timeout: retried below
          }
          if (attempt < 3) {
            await timer(attempt * 2000);
          }
        }
        this._logger.warn(
          `[sendWebhooks] webhook=${webhook.id} post=${postId} not delivered after 3 attempts`
        );
      })
    );
  }
  @ActivityMethod()
  async processPlug(data: {
    plugId: string;
    postId: string;
    delay: number;
    totalRuns: number;
    currentRun: number;
  }) {
    return this._integrationService.processPlugs(data);
  }

  @ActivityMethod()
  async processInternalPlug(data: {
    post: string;
    originalIntegration: string;
    integration: string;
    plugName: string;
    orgId: string;
    delay: number;
    information: any;
  }) {
    await this._integrationService.processInternalPlug(data);
  }

  @ActivityMethod()
  async refreshToken(
    integration: Integration
  ): Promise<false | AuthTokenDetails> {
    const getIntegration = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    try {
      const refresh = await this._refreshIntegrationService.refresh(
        integration
      );
      if (!refresh) {
        return false;
      }

      if (getIntegration.refreshWait) {
        await timer(10000);
      }

      return refresh;
    } catch (err) {
      // The token refreshed but the channel could not be reached again;
      // the reason goes to the customer (upstream #1884).
      await this._refreshIntegrationService.setBetweenSteps(
        integration,
        (err as Error)?.message || ''
      );
      return false;
    }
  }

  @ActivityMethod()
  async refreshTokenWithCause(
    integration: Integration,
    cause: string
  ): Promise<false | AuthTokenDetails> {
    const getIntegration = this._integrationManager.getSocialIntegration(
      integration.providerIdentifier
    );

    try {
      const refresh = await this._refreshIntegrationService.refresh(
        integration,
        cause
      );
      if (!refresh) {
        return false;
      }

      if (getIntegration.refreshWait) {
        await timer(10000);
      }

      return refresh;
    } catch (err) {
      await this._refreshIntegrationService.setBetweenSteps(
        integration,
        cause || (err as Error)?.message || ''
      );
      return false;
    }
  }
}
