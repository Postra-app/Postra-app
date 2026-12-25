import { ActivityFailure, ApplicationFailure } from '@temporalio/workflow';
import { TimeoutFailure, TimeoutType } from '@temporalio/common';
import { PUBLISHING_PREFIX } from '@gitroom/nestjs-libraries/temporal/temporal.publishing';

// Retries of one publish (post or comment) on top of the first attempt; the
// same budget the SDK retry policy gave v1.0.8.
export const MAX_PUBLISH_RETRIES = 2;

// Whether a failed postSocial / postComment may run again.
// - 'now': heartbeat timeout and the activity never said it was publishing —
//   the worker died before anything reached the platform.
// - 'later': an ordinary retryable error, retried 2 minutes apart as the SDK
//   did in v1.0.8 (the releaseId guard in the activity still applies).
// - 'no': typed failures (handled by the caller), a heartbeat timeout after
//   publishing started, or a startToCloseTimeout — the platform may have the
//   post, so the user is asked to check instead.
export const publishRetry = (err: unknown): 'now' | 'later' | 'no' => {
  if (!(err instanceof ActivityFailure)) return 'no';
  const cause = err.cause;
  if (cause instanceof TimeoutFailure) {
    const details = cause.lastHeartbeatDetails;
    const publishing =
      typeof details === 'string' && details.startsWith(PUBLISHING_PREFIX);
    return cause.timeoutType === TimeoutType.HEARTBEAT && !publishing
      ? 'now'
      : 'no';
  }
  if (cause instanceof ApplicationFailure) {
    return cause.nonRetryable ? 'no' : 'later';
  }
  return 'no';
};

// What a failed publish tells the customer after "We couldn't confirm your
// post on <platform>". The platform's own words help ("Invalid media").
// Temporal's do not: a worker that died while publishing left "activity
// Heartbeat timeout" in the customer's notification (2026-12-25). A timeout
// gives no reason; the notification still says to check the channel.
export const publishFailureReason = (err: unknown): string => {
  if (err instanceof ActivityFailure) {
    return err.cause instanceof TimeoutFailure ? '' : err.cause?.message || '';
  }
  return (err as { message?: string })?.message || '';
};
