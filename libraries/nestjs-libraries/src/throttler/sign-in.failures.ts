import { SetMetadata } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

const COUNT_ONLY_FAILURES = 'sign-in:count-only-failures';

/**
 * A way of signing in. Homes, offices and mobile networks share one address,
 * so counting every sign-in shut out people with the right password: the
 * sixth from one address within fifteen minutes was refused. Only failed ones
 * count here. Guessing one account is stopped sooner, by that account's own
 * lock after ten wrong passwords (auth.service.ts); this one stops an address
 * that tries many accounts.
 */
export const CountOnlyFailures = () => SetMetadata(COUNT_ONLY_FAILURES, true);
export const countsOnlyFailures = COUNT_ONLY_FAILURES;

export const MAX_FAILED_SIGN_INS = 30;
const WINDOW_SECONDS = 15 * 60;

type Answer = {
  statusCode: number;
  locals?: Record<string, unknown>;
  setHeader: (name: string, value: string) => unknown;
  once: (event: 'finish', listener: () => void) => unknown;
};

/** For a sign-in that failed although it is answered 200. */
export const markSignInFailed = (response: {
  locals: Record<string, unknown>;
}) => {
  response.locals.signInFailed = true;
};

const giveBack = async (key: string) => {
  // The window can end while a sign-in runs: never leave a count below zero.
  if ((await ioRedis.decr(key)) < 0) {
    await ioRedis.del(key);
  }
};

/**
 * Refuses an address with too many failures. Every attempt is counted as it
 * arrives and given back when it succeeds, so many sent at the same moment
 * cannot all pass before the first one is counted.
 */
export const limitFailedSignIns = async (address: string, response: Answer) => {
  const key = `signin_failures:${address}`;
  const total = await ioRedis.incr(key);
  let left = await ioRedis.ttl(key);
  // As in the account's lock: a count without an expiry never ends.
  if (total === 1 || left < 0) {
    await ioRedis.expire(key, WINDOW_SECONDS);
    left = WINDOW_SECONDS;
  }
  if (total > MAX_FAILED_SIGN_INS) {
    await giveBack(key);
    response.setHeader('Retry-After', String(left));
    throw new ThrottlerException();
  }
  response.once('finish', () => {
    const { statusCode, locals } = response;
    const failed =
      !!locals?.signInFailed ||
      (statusCode >= 400 && statusCode < 500 && statusCode !== 429);
    if (!failed) {
      giveBack(key).catch((): void => undefined);
    }
  });
};
