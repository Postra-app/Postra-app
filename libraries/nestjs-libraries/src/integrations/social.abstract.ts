import { timer } from '@gitroom/helpers/utils/timer';
import { Integration } from '@prisma/client';
import { ApplicationFailure } from '@temporalio/activity';
import { readOrFetch } from '@gitroom/helpers/utils/read.or.fetch';
import sharp from 'sharp';
import {
  mayRunAgain,
  noteAccepted,
} from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';

export type ValidityMedia = {
  path: string;
  thumbnail?: string;
  alt?: string;
};

// Temporal serializes the whole ApplicationFailure (message + details) into the
// workflow history and ships it over gRPC, which has a hard 4MB frame limit.
// Provider error bodies can be huge (full HTML error pages, base64 media echoed
// back, stack traces), so every string that goes into a failure is capped — one
// oversized error would otherwise fail the whole workflow with
// "GRPC Message too large" instead of surfacing the real publish error.
const MAX_FAILURE_MESSAGE = 2_000;
const MAX_FAILURE_FIELD = 4_000;

export function truncateForTemporal(value: any, max: number): string {
  if (value === null || value === undefined) {
    return '';
  }

  const str = typeof value === 'string' ? value : safeStringify(value);
  if (str.length <= max) {
    return str;
  }

  return `${str.slice(0, max)}… [truncated ${str.length - max} chars]`;
}

// The request we sent and the platform's answer, as a failure keeps them. Some
// platforms take the access token in the request itself, and a failure is
// written to Temporal's history and to the post.
const failureField = (value: unknown) =>
  sanitizeSecrets(truncateForTemporal(value, MAX_FAILURE_FIELD));
const failureMessage = (message: string) =>
  sanitizeSecrets(truncateForTemporal(message, MAX_FAILURE_MESSAGE));

export class RefreshToken extends ApplicationFailure {
  constructor(identifier: string, json: string, body: BodyInit, message = '') {
    super(failureMessage(message), 'refresh_token', true, [
      {
        identifier,
        json: failureField(json),
        body: failureField(body),
      },
    ]);
  }
}

export class BadBody extends ApplicationFailure {
  constructor(identifier: string, json: string, body: BodyInit, message = '') {
    super(failureMessage(message), 'bad_body', true, [
      {
        identifier,
        json: failureField(json),
        body: failureField(body),
      },
    ]);
  }
}

// The platform said it cannot take anything right now (429, 503) and has taken
// nothing from this attempt. Retryable: the post workflow runs the publish
// again in 2 minutes, twice, before the post is marked as failed.
export class PlatformBusy extends ApplicationFailure {
  constructor(identifier: string, json: string, message = '') {
    super(failureMessage(message), 'platform_busy', false, [
      { identifier, json: failureField(json) },
    ]);
  }
}

// The HTTP status in an error of a platform's own library: googleapis (status,
// code), node-telegram-bot-api (errorCode), @atproto (status), twitter-api-v2
// (code). Some keep it as text, next to codes such as ECONNRESET.
const libraryStatus = (err: any): number | undefined =>
  [err?.status, err?.errorCode, err?.code, err?.response?.status]
    .map(Number)
    .find((status) => status >= 100 && status < 600);

// Thrown when the platform accepted our upload but its media processing did
// not finish inside the activity budget. nonRetryable: the post may already
// be live on the platform, and an automatic retry of the whole publish is
// exactly how duplicate posts happen (H1). The workflow surfaces it as a
// regular publish error and the post ends in ERROR for the user to check.
export class ProcessingTimeout extends ApplicationFailure {
  constructor(identifier: string, message = '') {
    super(
      message || `${identifier}: media processing did not finish in time`,
      'processing_timeout',
      true,
      [{ identifier }]
    );
  }
}

export class NotEnoughScopes {
  constructor(
    // What to do, not the OAuth word for it: the customer unticked a box on
    // the platform's consent screen. The web app names the platform.
    public message = 'The platform did not grant every permission Postra needs. Connect again and leave all the boxes ticked.'
  ) {}
}

// Strips token-ish query params / JSON fields so full URLs and bodies can be
// logged without leaking credentials (Meta puts access_token in the query string).
export function sanitizeSecrets(text: string) {
  return (text || '').replace(
    /(access_token|refresh_token|appsecret_proof|client_secret|api_key|token)(=|\\?":\s*\\?")([^&\s"'\\]+)/gi,
    '$1$2***'
  );
}

// LinkedIn answers with the chain of its own Java errors, and the reason after
// "serviceErrorMessage:" at the end of it. The whole chain went into the email
// about a failed comment (29 December 2026).
function withoutJavaErrors(message: string): string {
  if (!/\b(?:java|com\.linkedin)\.[\w.]+Exception\b/.test(message)) {
    return message;
  }
  return message.split('serviceErrorMessage:')[1] || '';
}

// Pulls the human sentence out of a platform's error body, so a provider
// without its own handleErrors still tells the user why (Mastodon's "Cannot
// attach more than four files" used to reach the email as "Unknown Error").
export function providerErrorMessage(json: string): string | undefined {
  let body: any;
  try {
    body = JSON.parse(json || '{}');
  } catch {
    return undefined;
  }

  const candidates = [
    body?.error?.error_user_msg,
    body?.error?.message,
    body?.error,
    body?.error_description,
    body?.message,
    body?.errors?.[0]?.message,
    body?.errors?.[0]?.detail,
    body?.detail,
  ];
  const found = candidates
    .map((c) => (typeof c === 'string' ? withoutJavaErrors(c) : ''))
    .find((c) => c.trim().length > 0);

  return found ? sanitizeSecrets(found.trim()).slice(0, 300) : undefined;
}

/**
 * The JSON of a token-refresh answer, or an error that keeps the HTTP status.
 * Read as plain JSON, a 503 or a 429 came back without a token, which the
 * caller cannot tell from a revoked grant: the channel was marked for
 * reconnecting over an outage. With the status on the error,
 * `isTransientRefreshError` leaves the channel for the next attempt, and a
 * real refusal still names the platform's reason (secrets stripped).
 */
export async function refreshJson(platform: string, res: Response): Promise<any> {
  // A connection dropped while the body arrives must stay an error (a
  // network outage), not turn into an empty answer. Stubbed answers in tests
  // may only have json().
  const text: string =
    typeof res.text === 'function'
      ? await res.text()
      : JSON.stringify((await res.json?.()) ?? {});
  if (typeof res.status === 'number' && res.status >= 400) {
    const reason = providerErrorMessage(text) || 'no reason given';
    throw Object.assign(
      new Error(`${platform} refused the refresh (${res.status}: ${reason})`),
      { status: res.status }
    );
  }
  try {
    return JSON.parse(text || '{}');
  } catch {
    return {};
  }
}

function safeStringify(obj: any) {
  const seen = new WeakSet();

  return JSON.stringify(obj, (key, value) => {
    if (typeof value === 'object' && value !== null) {
      if (seen.has(value)) {
        return '[Circular]';
      }
      seen.add(value);
    }
    return value;
  });
}

export abstract class SocialAbstract {
  abstract identifier: string;
  maxConcurrentJob = 1;

  public handleErrors(
    body: string,
    status: number
  ):
    | { type: 'refresh-token' | 'bad-body' | 'retry'; value: string }
    | undefined {
    return undefined;
  }

  /**
   * Server-side replacement for the old client-side `checkValidity`.
   * Validates the media attached to a post (and its comments) against the
   * provider rules. Returns `true` when valid, or an error message string.
   *
   * `posts` mirrors the client shape: the outer array is the main post followed
   * by each comment, the inner array is the media items for that entry.
   *
   * Note: video-duration validations that used to run in the browser are not
   * re-implemented here (no ffmpeg dependency). Image-dimension checks use sharp.
   */
  async checkValidity(
    posts: Array<ValidityMedia[]>,
    settings: any,
    additionalSettings: any[]
  ): Promise<string | true> {
    return true;
  }

  /** Reads the pixel dimensions of an image via sharp (works for http or local paths). */
  protected async getImageDimensions(
    path: string
  ): Promise<{ width: number; height: number }> {
    // Stored media paths are relative (e.g. "uploads/x.png"); resolve them to a
    // fetchable URL the same way posts.service.updateMedia does.
    const url =
      path?.indexOf('http') === -1
        ? `${process.env.FRONTEND_URL}/${path}`
        : path;
    const { width = 0, height = 0 } = await sharp(await readOrFetch(url), {
      limitInputPixels: 100_000_000,
    }).metadata();
    return { width, height };
  }

  public async mention(
    token: string,
    d: { query: string },
    id: string,
    integration: Integration
  ): Promise<
    | { id: string; label: string; image: string; doNotCache?: boolean }[]
    | { none: true }
  > {
    return { none: true };
  }

  // For channels that publish through the platform's own library instead of
  // this.fetch: its 429 or 503 becomes the same retryable PlatformBusy, unless
  // the platform has already taken something from this attempt. Any other error
  // is returned as it was.
  protected whenBusy(err: unknown): unknown {
    if (err instanceof ApplicationFailure) return err;
    const status = libraryStatus(err);
    if ((status !== 429 && status !== 503) || !mayRunAgain()) return err;
    const body = safeStringify(err);
    const handled = this.handleErrors(body, status);
    if (handled?.type === 'bad-body') return err;
    return Object.assign(
      new PlatformBusy(
        this.identifier,
        body,
        handled?.value || (err as Error)?.message || 'Unknown Error'
      ),
      { status }
    );
  }

  async runInConcurrent<T>(
    func: (...args: any[]) => Promise<T>,
    ignoreConcurrency?: boolean
  ) {
    let globalErr = {};
    let value: any;
    try {
      value = await func();
    } catch (err) {
      // Already classified by the provider (a curated BadBody, a refresh, or
      // media still processing on a post that may be live): keep it instead of
      // re-wrapping it as 'Unknown Error' (upstream 0c9d39400).
      if (
        err instanceof BadBody ||
        err instanceof RefreshToken ||
        err instanceof PlatformBusy ||
        err instanceof ProcessingTimeout
      ) {
        throw err;
      }
      const busy = this.whenBusy(err);
      if (busy instanceof PlatformBusy) {
        throw busy;
      }
      const handle = this.handleErrors(safeStringify(err), 200);
      console.error(
        `[social:${this.identifier}] provider call threw handled=${
          handle ? `${handle.type} (${handle.value})` : 'none'
        } error=${sanitizeSecrets(safeStringify(err)).slice(0, 4000)}`
      );
      value = { err: true, value: 'Unknown Error', ...(handle || {}) };
      globalErr = err;
    }

    if (value && value?.err && value?.value) {
      if (value.type === 'refresh-token') {
        throw new RefreshToken(
          '',
          safeStringify({}),
          {} as any,
          value.value || ''
        );
      }
      throw new BadBody('', safeStringify(globalErr), {} as any, value.value || '');
    }

    return value;
  }

  // What this.fetch sends with. A provider whose server the customer names
  // replaces it with one that checks every connection (instance.fetch.ts).
  protected httpFetch: typeof globalThis.fetch = (url, init) =>
    fetch(url, init);

  async fetch(
    url: string,
    options: RequestInit = {},
    identifier = '',
    totalRetries = 0,
    ignoreConcurrency = false,
    message = '',
  ): Promise<Response> {
    // Social APIs occasionally hang forever; without a signal the fetch pins
    // the Temporal activity until startToClose. 120s accommodates slow media
    // uploads while still bounding the call. Callers may pass their own signal.
    const request = await this.httpFetch(url, {
      ...options,
      signal: options.signal ?? AbortSignal.timeout(120_000),
    });

    const reads = /^(GET|HEAD)$/i.test(options.method || 'GET');
    if (request.status === 200 || request.status === 201) {
      if (!reads) noteAccepted();
      return request;
    }

    let json = '{}';
    try {
      json = await request.text();
    } catch (err) {
      json = '{}';
    }

    const handleError = this.handleErrors(json || '{}', request.status);

    // The raw platform response never survives into Temporal's "Activity failed"
    // log line (details render as [Object]), so this is the only place the real
    // error (e.g. Meta's error_subcode/error_user_msg) gets recorded.
    console.error(
      `[social:${this.identifier}] request failed status=${
        request.status
      } attempt=${totalRetries + 1} handled=${
        handleError ? `${handleError.type} (${handleError.value})` : 'none'
      } url=${sanitizeSecrets(url)} response=${sanitizeSecrets(json).slice(
        0,
        4000
      )}`
    );

    const reason =
      handleError?.value || providerErrorMessage(json) || 'Unknown Error';

    // The status rides along so a refresh can tell an outage (429, 5xx)
    // from a refused grant (isTransientRefreshError).
    const withStatus = <T extends object>(err: T) =>
      Object.assign(err, { status: request.status });

    // 503 is the server saying it did not take the request. After a 502 or a
    // 504 it may have, so only a read is sent again.
    const busy =
      request.status === 429 ||
      (request.status === 503 && handleError?.type !== 'bad-body') ||
      (reads && (request.status === 502 || request.status === 504));

    if (totalRetries > 2) {
      if (busy && handleError?.type !== 'bad-body' && mayRunAgain()) {
        throw withStatus(new PlatformBusy(identifier, json, reason));
      }
      throw withStatus(
        new BadBody(identifier, json, options.body || '{}', reason)
      );
    }

    if (
      busy ||
      (request.status === 500 && !handleError) ||
      json.includes('rate_limit_exceeded') ||
      json.includes('Rate limit')
    ) {
      await timer(5000);
      return this.fetch(
        url,
        options,
        identifier,
        totalRetries + 1,
        ignoreConcurrency,
        reason
      );
    }

    if (handleError?.type === 'retry') {
      await timer(5000);
      return this.fetch(
        url,
        options,
        identifier,
        totalRetries + 1,
        ignoreConcurrency,
        reason
      );
    }

    if (
      (request.status === 401 &&
        (handleError?.type === 'refresh-token' || !handleError)) ||
      handleError?.type === 'refresh-token'
    ) {
      throw withStatus(
        new RefreshToken(identifier, json, options.body!, handleError?.value)
      );
    }

    throw withStatus(new BadBody(identifier, json, options.body!, reason));
  }

  checkScopes(required: string[], got: string | string[]) {
    if (Array.isArray(got)) {
      if (!required.every((scope) => got.includes(scope))) {
        throw new NotEnoughScopes();
      }

      return true;
    }

    const newGot = decodeURIComponent(got);

    const splitType = newGot.indexOf(',') > -1 ? ',' : ' ';
    const gotArray = newGot.split(splitType);
    if (!required.every((scope) => gotArray.includes(scope))) {
      throw new NotEnoughScopes();
    }

    return true;
  }
}
