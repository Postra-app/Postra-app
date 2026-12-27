import { PostActivity } from '@gitroom/orchestrator/activities/post.activity';
import {
  ActivityFailure,
  ApplicationFailure,
  startChild,
  proxyActivities,
  sleep,
  defineSignal,
  setHandler,
} from '@temporalio/workflow';
import dayjs from 'dayjs';
import { sortBy } from 'lodash';
import { platformName } from '@gitroom/helpers/utils/platform.name';
import { PostResponse } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { TypedSearchAttributes } from '@temporalio/common';
import {
  MAX_PUBLISH_RETRIES,
  publishFailureReason,
  publishRetry,
} from './publish.retry';
import { postId as postIdSearchParam } from '@gitroom/nestjs-libraries/temporal/temporal.search.attribute';

const proxyTaskQueue = (taskQueue: string) => {
  return proxyActivities<PostActivity>({
    startToCloseTimeout: '10 minute',
    taskQueue,
    retry: {
      maximumAttempts: 3,
      backoffCoefficient: 1,
      initialInterval: '2 minutes',
    },
  });
};

// postSocialById and postCommentById publish, so they get no automatic
// retries: a retried attempt whose predecessor is still running, or already reached the
// platform, posts twice. The workflow retries them itself (publishRetry).
// They heartbeat every 15 s (temporal.heartbeat.ts), so a 3-minute silence
// means the worker is gone — a deploy, a watchdog restart, an OOM — and the
// post is picked up again in ~3 minutes instead of after the 10-minute
// startToCloseTimeout. 30 minutes leaves room for long video uploads, which
// keep heartbeating.
const proxyPublishQueue = (taskQueue: string) => {
  return proxyActivities<PostActivity>({
    startToCloseTimeout: '30 minute',
    heartbeatTimeout: '3 minute',
    taskQueue,
    retry: {
      maximumAttempts: 1,
    },
  });
};

// Reads and state changes: one or two queries on our own database, done in
// milliseconds and safe to run twice. When Temporal goes away while one of
// them runs, its result is lost and the only thing that notices is the
// startToCloseTimeout: at 10 minutes, plus 2 until the retry, a post saved in
// that second went out 12 minutes late. With 30 seconds it is tried again
// within a minute. The attempts are spread over 6 minutes, so a database
// that is down for a few minutes is still waited for.
const {
  getPostsToPublish,
  getPostToPublish,
  changeState,
  updatePost,
  clearReleases,
  isCommentableById,
  commentSupportById,
} = proxyActivities<PostActivity>({
  startToCloseTimeout: '30 seconds',
  retry: {
    maximumAttempts: 7,
    initialInterval: '10 seconds',
    backoffCoefficient: 2,
    maximumInterval: '2 minutes',
  },
});

// These reach a person or a customer's server (mail, push, webhooks): a second
// run sends again, so they keep the long limit.
const { notSentWithoutPlan, inAppNotification, sendWebhooks } =
  proxyActivities<PostActivity>({
    startToCloseTimeout: '10 minute',
    retry: {
      maximumAttempts: 3,
      backoffCoefficient: 1,
      initialInterval: '2 minutes',
    },
  });

// The name the customer gave the channel, as the calendar shows it.
const channelName = (post: {
  integration?: { name: string; customName?: string | null } | null;
}) => post.integration?.customName || post.integration?.name;

const poke = defineSignal('poke');

const iterate = Array.from({ length: 5 });

// A plug (an automatic comment or repost) whose request may have reached the
// platform before it failed: integration.service marks it like a publish, and
// the failure arrives as publish_unknown. Trying again could comment twice,
// so the plug stops here.
const plugOutcomeUnknown = (err: unknown) =>
  err instanceof ActivityFailure &&
  err.cause instanceof ApplicationFailure &&
  err.cause.type === 'publish_unknown';

const needsRefresh = (err: unknown): err is ActivityFailure =>
  err instanceof ActivityFailure &&
  err.cause instanceof ApplicationFailure &&
  err.cause.type === 'refresh_token';

// v1.0.10 (no tokens in the history): Temporal records every input and output
// of an activity, and v1.0.9 passed whole channel rows between them, so the
// history held the channel's tokens, readable after a refresh. This version
// carries the channel's id: each activity reads the row itself, uses the
// tokens in memory and returns none of them. A refresh stores the new token,
// and the next attempt reads it from there.
//
// It behaves as v1.0.9 did otherwise (see the notes there); the changes that
// were behind patched() are plain code, since no v1.0.10 run predates them.
export async function postWorkflowV110({
  taskQueue,
  postId,
  organizationId,
  postNow = false,
}: {
  taskQueue: string;
  postId: string;
  organizationId: string;
  postNow?: boolean;
}) {
  // Dynamic task queue, for concurrency
  const { postSocialById, postCommentById } = proxyPublishQueue(taskQueue);
  const {
    refreshTokenById,
    internalPlugsById,
    globalPlugsById,
    processInternalPlug,
    processPlug,
  } = proxyTaskQueue(taskQueue);

  let poked = false;
  setHandler(poke, () => {
    poked = true;
  });

  // get all the posts and comments to post
  const firstPost = await getPostToPublish(organizationId, postId);

  // in case doesn't exists for some reason, fail it
  if (!firstPost) {
    await changeState(postId, 'ERROR', 'No Post');
    return;
  }

  if (!postNow && firstPost.state !== 'QUEUE') {
    await changeState(firstPost.id, 'ERROR', 'Already posted', [firstPost]);
    return;
  }

  // if it's a repeatable post, we should ignore this.
  if (!postNow) {
    await sleep(
      dayjs(firstPost.publishDate).isBefore(dayjs())
        ? 0
        : dayjs(firstPost.publishDate).diff(dayjs(), 'millisecond')
    );
  }

  // The repeat interval counts from here, the moment the post is due. It was
  // taken before the wait above, so a post scheduled 10 days ahead with a
  // 1-day interval had 10 days already "used up" and repeated at once.
  const startTime = new Date();

  const postsListBefore = await getPostsToPublish(organizationId, postId);
  const [post] = postsListBefore;

  if (!post) {
    // The plan ended while the post waited (a trial without a card ran out):
    // the post is not sent, says why, and the customer is told. It used to
    // turn red as "No Post" with nothing said.
    if (await notSentWithoutPlan(organizationId, postId)) {
      return;
    }
    await changeState(postId, 'ERROR', 'No Post');
    return;
  }

  // The post as it is now, after the wait, not as it was when this run
  // started. An edit ends the run of the old schedule (posts.service
  // startWorkflow), but only if Temporal answers at that moment: when it did
  // not, this run woke at the old time and published a post its author had
  // turned back into a draft, or had moved to a later date. Nothing is
  // marked failed: a draft stays a draft, and a post moved later is
  // published by the run started for its new time (or by the sweep for
  // missed posts, once that time has passed).
  if (
    !postNow &&
    (post.state !== 'QUEUE' ||
      dayjs(post.publishDate).isAfter(dayjs().add(1, 'minute')))
  ) {
    return;
  }

  // if refresh is needed from last time, let's inform the user
  if (post.integration?.refreshNeeded) {
    const platform = platformName(post.integration.providerIdentifier);
    await inAppNotification(
      post.organizationId,
      `We couldn't post to ${platform} for ${channelName(post)}`,
      `We couldn't post to ${platform} for ${channelName(post)} because the channel needs to be reconnected. Open its menu, choose Reconnect channel and try again.`,
      true,
      false,
      'info'
    );

    await changeState(
      postsListBefore[0].id,
      'ERROR',
      'Refresh channel needed',
      postsListBefore
    );
    return;
  }

  // if it's disabled, inform the user
  if (post.integration?.disabled) {
    const platform = platformName(post.integration.providerIdentifier);
    await inAppNotification(
      post.organizationId,
      `We couldn't post to ${platform} for ${channelName(post)}`,
      `We couldn't post to ${platform} for ${channelName(post)} because it's disabled. Please enable it and try again.`,
      true,
      false,
      'info'
    );

    await changeState(
      postsListBefore[0].id,
      'ERROR',
      'Channel disabled',
      postsListBefore
    );
    return;
  }

  // Do we need to post comment for this social?
  const toComment: boolean =
    postsListBefore.length === 1
      ? false
      : await isCommentableById(organizationId, post.integration.id);

  const postsList = toComment ? postsListBefore : [postsListBefore[0]];

  // Comments the user attached that this channel can't publish. They are only
  // reported once the main post is out — if the post itself fails, the error
  // path below already covers the whole group.
  const skippedComments = toComment ? [] : postsListBefore.slice(1);

  // An intentional re-publish (post-now on an already published post, or a
  // repeat-post cycle) must not be blocked by the idempotency guard in
  // postSocial — wipe the previous release so this run starts clean.
  if (postNow) {
    await clearReleases(
      organizationId,
      postsList.map((p) => p.id)
    );
  }

  // list of all the saved results
  const postsResults: PostResponse[] = [];

  // Set when a comment fails after the post itself went out. The post stays
  // published and the run finishes normally; only the comment is flagged.
  let failedComment: { post: (typeof postsList)[number]; err: any } | null =
    null;

  // iterate over the posts
  for (let i = 0; i < postsList.length; i++) {
    const before = postsResults.length;
    let retries = 0;
    let delayed = false;
    // this is a small trick to repeat an action in case of token refresh
    for (const _ of iterate) {
      try {
        // first post the main post
        if (i === 0) {
          postsResults.push(
            ...(await postSocialById(organizationId, post.integration.id, [
              postsList[i],
            ]))
          );

          // then post the comments if any
        } else {
          // a retried comment has already waited its delay
          if (postsList[i].delay && !delayed) {
            delayed = true;
            await sleep(60000 * Math.max(0, Number(postsList[i].delay ?? 0)));
          }

          postsResults.push(
            ...(await postCommentById(
              organizationId,
              post.integration.id,
              postsResults[0].postId,
              postsResults.length === 1
                ? undefined
                : postsResults[i - 1].postId,
              [postsList[i]]
            ))
          );
        }

        // The platform has the post from here on. A failure to record it
        // again or to tell the user must not turn it into an error and stop
        // its comments; postSocial saved the release already.
        try {
          // mark post as successful
          await updatePost(
            postsList[i].id,
            postsResults[i].postId,
            postsResults[i].releaseURL,
            organizationId
          );

          if (i === 0) {
            // send notification on a sucessful post
            await inAppNotification(
              post.integration.organizationId,
              `Your post has been published on ${platformName(
                post.integration.providerIdentifier
              )}`,
              `Your post has been published on ${platformName(
                post.integration.providerIdentifier
              )} at ${postsResults[0].releaseURL}`,
              true,
              true,
              'success',
              // For the phone's push: a tap opens this post.
              postsList[i].id
            );
          }
        } catch {
          // recorded by postSocial; nothing to undo
        }

        // break the current while to move to the next post
        break;
      } catch (err) {
        // if token refresh is needed, do it and repeat
        if (needsRefresh(err)) {
          const { refreshed } = await refreshTokenById(
            organizationId,
            post.integration.id,
            err.cause?.message || ''
          );
          if (!refreshed) {
            await changeState(postsList[0].id, 'ERROR', err, postsList);
            return false;
          }

          continue;
        }

        const retry = publishRetry(err);
        if (retry !== 'no' && retries < MAX_PUBLISH_RETRIES) {
          retries++;
          if (retry === 'later') {
            await sleep('2 minutes');
          }
          continue;
        }

        // A comment that fails must not drag the already-published post into
        // ERROR — it really did go out, and marking the whole group failed is
        // how a successful publish ends up looking broken in the calendar.
        // Stop the chain (later comments reply to this one) and finish the run:
        // webhooks and plugs still belong to a post that exists.
        if (i > 0) {
          failedComment = { post: postsList[i], err };
          break;
        }

        // for other errors, change state and inform the user if needed
        await changeState(postsList[0].id, 'ERROR', err, postsList);

        // specific case for bad body errors
        const platform = platformName(post.integration?.providerIdentifier || '');
        if (
          err instanceof ActivityFailure &&
          err.cause instanceof ApplicationFailure &&
          // platform_busy: refused every time, so nothing can have gone out
          (err.cause.type === 'bad_body' || err.cause.type === 'platform_busy')
        ) {
          await inAppNotification(
            post.organizationId,
            `Error posting${i === 0 ? ' ' : ' comments '}on ${platform} for ${channelName(post)}`,
            `An error occurred while posting${i === 0 ? ' ' : ' comments '}on ${platform}${err?.cause?.message ? `: ${err?.cause?.message}` : ``}`,
            true,
            false,
            'fail'
          );
          return false;
        }

        // Any other error stops the workflow. The platform may have accepted
        // the post right before the failure (e.g. an activity timeout during
        // a media-processing poll) — blindly repeating the publish loop here
        // is how duplicate posts happened (H1). The post stays in ERROR and
        // the user can retry once they've checked the channel.
        //
        // v1.0.8: until now only bad_body told the user anything; every other
        // failure turned the post red in silence — no bell, no email
        // (a Telegram failure on production). Say so, and say to
        // check the channel before retrying, for the reason above.
        const reason = publishFailureReason(err);
        await inAppNotification(
          post.organizationId,
          `Error posting on ${platform} for ${channelName(post)}`,
          `We couldn't confirm your post on ${platform}${
            reason ? `: ${String(reason).slice(0, 300)}` : ''
          }. Check the channel before trying again, it may have gone out.`,
          true,
          false,
          'fail'
        );
        return false;
      }
    }

    if (failedComment) {
      break;
    }

    if (postsResults.length === before) {
      // all retries exhausted without success
      return false;
    }
  }

  // The post is out. If the channel couldn't take the comments attached to it,
  // say so and park those rows in ERROR — leaving them in QUEUE made the loss
  // invisible everywhere (no notification, no /admin/errors entry, nothing).
  if (skippedComments.length) {
    const channel = platformName(post.integration.providerIdentifier);
    const many = skippedComments.length > 1;

    // A platform with no comment API at all (TikTok) is not a missing
    // permission, and saying so sent users looking for a setting that doesn't
    // exist.
    const noApi =
      (await commentSupportById(organizationId, post.integration.id)) ===
      'no_api';

    const reason = noApi
      ? `${channel} doesn't let apps post comments`
      : `${channel} has not granted this channel the permission needed to post comments`;

    for (const comment of skippedComments) {
      await changeState(
        comment.id,
        'ERROR',
        `Comment not published: ${reason}.`,
        [comment]
      );
    }

    await inAppNotification(
      post.organizationId,
      `Your ${channel} post went out without its comments`,
      `Your post was published on ${channel}, but ${
        many ? 'the comments' : 'the comment'
      } attached to it could not be: ${reason}. The text is still saved on the post, so you can add ${
        many ? 'them' : 'it'
      } on ${channel} yourself.`,
      true,
      false,
      'fail'
    );
  }

  // A comment the channel accepted in principle but the platform rejected in
  // practice. Same treatment: flag the comment, leave the post published.
  if (failedComment) {
    const channel = platformName(post.integration.providerIdentifier);
    const reason = failedComment.err?.cause?.message
      ? `: ${failedComment.err.cause.message}`
      : '';

    await changeState(failedComment.post.id, 'ERROR', failedComment.err, [
      failedComment.post,
    ]);

    await inAppNotification(
      post.organizationId,
      `Your ${channel} post went out, but a comment didn't`,
      `Your post was published on ${channel}, but one of the comments attached to it could not be posted${reason}. The text is still saved on the post, so you can add it on ${channel} yourself.`,
      true,
      false,
      'fail'
    );
  }

  // send webhooks for the post
  await sendWebhooks(
    postsResults[0].postId,
    post.organizationId,
    post.integration.id
  );

  // load internal plugs like repost by other users
  const internalPlugsList = await internalPlugsById(
    organizationId,
    post.integration.id,
    JSON.parse(post.settings)
  );

  // load global plugs, like repost a post if it gets to a certain number of likes
  const globalPlugsList = (
    await globalPlugsById(organizationId, post.integration.id)
  ).reduce(
    (all, current) => {
      for (let i = 1; i <= current.totalRuns; i++) {
        all.push({
          ...current,
          delay: current.delay * i,
        });
      }

      return all;
    },
    []
  );

  // Check if the post is repeatable
  const repeatPost = !post.intervalInDays
    ? []
    : [
        {
          type: 'repeat-post',
          delay:
            post.intervalInDays * 24 * 60 * 60 * 1000 -
            (new Date().getTime() - startTime.getTime()),
        },
      ];

  // Sort all the actions by delay, so we can process them in order
  const list = sortBy(
    [...internalPlugsList, ...globalPlugsList, ...repeatPost],
    'delay'
  );

  // Every delay counts from here (just after the publish). Sleeping each one
  // in full added them up: a plug checking every 6 h ran at 6, 18 and 36 h
  // instead of 6, 12 and 18.
  const listStart = Date.now();

  // process all the plugs in order, we are using while because in some cases we need to remove items from the list
  while (list.length > 0) {
    // get the next to process
    const todo = list.shift();

    // wait for the delay
    const delay = Number(todo.delay ?? 0);
    await sleep(Math.max(0, delay - (Date.now() - listStart)));

    // process internal plug
    if (todo.type === 'internal-plug') {
      for (const _ of iterate) {
        try {
          await processInternalPlug({ ...todo, post: postsResults[0].postId });
        } catch (err) {
          if (needsRefresh(err)) {
            const { refreshed } = await refreshTokenById(
              organizationId,
              todo.integration,
              err.cause?.message || ''
            );
            if (!refreshed) {
              break;
            }

            continue;
          }

          if (
            err instanceof ActivityFailure &&
            err.cause instanceof ApplicationFailure &&
            err.cause.type === 'bad_body'
          ) {
            break;
          }

          if (plugOutcomeUnknown(err)) {
            break;
          }

          continue;
        }
        break;
      }
    }

    // process global plug
    if (todo.type === 'global') {
      for (const _ of iterate) {
        try {
          const process = await processPlug({
            ...todo,
            postId: postsResults[0].postId,
          });
          if (process) {
            const toDelete = list
              .reduce((all, current, index) => {
                if (current.plugId === todo.plugId) {
                  all.push(index);
                }

                return all;
              }, [])
              .reverse();

            for (const index of toDelete) {
              list.splice(index, 1);
            }
          }
        } catch (err) {
          if (needsRefresh(err)) {
            const { refreshed } = await refreshTokenById(
              organizationId,
              post.integration.id,
              err.cause?.message || ''
            );
            if (!refreshed) {
              break;
            }

            continue;
          }

          if (
            err instanceof ActivityFailure &&
            err.cause instanceof ApplicationFailure &&
            err.cause.type === 'bad_body'
          ) {
            break;
          }

          if (plugOutcomeUnknown(err)) {
            break;
          }

          continue;
        }

        break;
      }
    }

    // process repeat post in a new workflow, this is important so the other plugs can keep running
    if (todo.type === 'repeat-post') {
      await startChild(postWorkflowV110, {
        parentClosePolicy: 'ABANDON',
        args: [
          {
            taskQueue,
            postId,
            organizationId,
            postNow: true,
          },
        ],
        workflowId: `post_${post.id}_${makeId(10)}`,
        typedSearchAttributes: new TypedSearchAttributes([
          {
            key: postIdSearchParam,
            value: postId,
          },
        ]),
      });
    }
  }
}
