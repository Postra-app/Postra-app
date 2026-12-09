import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

// LinkedIn Pages run on the Community Management API's Standard Tier, whose
// daily limits LinkedIn does not publish; they reset at midnight UTC. Every
// call the LinkedIn Page provider makes to api.linkedin.com is counted here,
// in Redis, so the backend and the orchestrator on every instance add to one
// number, and so is every refusal for the rate limit (HTTP 429). /metrics
// reports both: the calls show the day's volume, the refusals are alerted on.

export const LINKEDIN_PAGE_CALLS_METRIC = 'postra_linkedin_page_api_calls_today';
export const LINKEDIN_PAGE_REFUSALS_METRIC =
  'postra_linkedin_page_api_refusals_today';

const KEEP_SECONDS = 3 * 24 * 60 * 60;

export const linkedinPageCallsKey = (now: Date) =>
  `linkedin-page:api-calls:${now.toISOString().slice(0, 10)}`;

export const linkedinPageRefusalsKey = (now: Date) =>
  `linkedin-page:api-refusals:${now.toISOString().slice(0, 10)}`;

/** Whether a request goes to LinkedIn's API, the host the daily limits count. */
export const isLinkedinApiCall = (url: unknown) => {
  try {
    const href =
      typeof url === 'string'
        ? url
        : url instanceof URL
          ? url.href
          : (url as { url?: string })?.url;
    return new URL(String(href)).host === 'api.linkedin.com';
  } catch {
    return false;
  }
};

const increment = async (key: string) => {
  const count = await ioRedis.incr(key);
  if (count === 1) {
    await ioRedis.expire(key, KEEP_SECONDS);
  }
};

const read = async (key: string) => {
  const value = Number(await ioRedis.get(key));
  return Number.isFinite(value) ? value : 0;
};

// Observational: a counter must never be why a post fails.
export const countLinkedinPageCall = async (now: Date = new Date()) => {
  try {
    await increment(linkedinPageCallsKey(now));
  } catch {
    /* never break the call */
  }
};

export const countLinkedinPageRefusal = async (now: Date = new Date()) => {
  try {
    await increment(linkedinPageRefusalsKey(now));
  } catch {
    /* never break the call */
  }
};

export const linkedinPageCallsToday = (now: Date = new Date()) =>
  read(linkedinPageCallsKey(now));

export const linkedinPageRefusalsToday = (now: Date = new Date()) =>
  read(linkedinPageRefusalsKey(now));
