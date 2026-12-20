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

const keyFor = (address: string) => `signin_failures:${address}`;

type Answer = {
  statusCode: number;
  setHeader: (name: string, value: string) => unknown;
  once: (event: 'finish', listener: () => void) => unknown;
};

const countFailure = async (address: string) => {
  const key = keyFor(address);
  const total = await ioRedis.incr(key);
  // As in the account's lock: a count without an expiry never ends.
  if (total === 1 || (await ioRedis.ttl(key)) < 0) {
    await ioRedis.expire(key, WINDOW_SECONDS);
  }
};

/** Refuses an address with too many failures; counts this one if it fails. */
export const limitFailedSignIns = async (address: string, response: Answer) => {
  const failures = Number((await ioRedis.get(keyFor(address))) || 0);
  if (failures >= MAX_FAILED_SIGN_INS) {
    const left = await ioRedis.ttl(keyFor(address));
    response.setHeader('Retry-After', String(left > 0 ? left : WINDOW_SECONDS));
    throw new ThrottlerException();
  }
  response.once('finish', () => {
    const { statusCode } = response;
    if (statusCode < 400 || statusCode >= 500 || statusCode === 429) return;
    countFailure(address).catch((): void => undefined);
  });
};
