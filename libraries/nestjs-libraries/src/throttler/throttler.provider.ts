import { ThrottlerGuard } from '@nestjs/throttler';
import {
  ExecutionContext,
  HttpException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Request, Response } from 'express';
import {
  countsOnlyFailures,
  limitFailedSignIns,
} from '@gitroom/nestjs-libraries/throttler/sign-in.failures';

// Copy of @nestjs/throttler's THROTTLER_LIMIT constant (not exported from the
// package root); @Throttle() stores metadata under `${THROTTLER_LIMIT}${name}`.
const THROTTLER_LIMIT_DEFAULT = 'THROTTLER:LIMITdefault';

/**
 * The client address as seen by the ALB (the last X-Forwarded-For entry;
 * nginx in front of the app forwards the ALB's header unchanged).
 *
 * Exported so a spec can pin the choice of the last hop: reading the first one
 * lets any caller mint a throttle bucket per request just by sending the header.
 */
export const clientIpFromForwardedFor = (header?: string): string => {
  const hops = (header || '')
    .split(',')
    .map((hop) => hop.trim())
    .filter(Boolean);
  return hops[hops.length - 1] || '';
};

/**
 * CopilotKit asks the AI runtime which agents exist on every page load
 * (`info` on POST /copilot/chat). It reads metadata and calls no model, but it
 * counted toward the route's AI limit, so a team clicking around used up its
 * organisation's allowance in minutes. The single-route envelope names one
 * method, and only `info` qualifies; `agent/run` is a model call whatever
 * else the body carries.
 */
export const isCopilotMetadataQuery = (body: unknown): boolean =>
  (body as { method?: unknown } | null | undefined)?.method === 'info';

const WORKS_WITHOUT_COUNTER = 'throttle:works-without-counter';

/**
 * For a route that only writes the customer's own posts and costs nothing:
 * when the store that counts requests (Redis) does not answer, the request
 * is let through uncounted. Without this, saving a post answered 500 for as
 * long as Redis was away although the database, where the post goes, was
 * fine (drill 2026-12-25). Not for sign-in, AI or media routes: there the
 * limit is the protection, and they stay refused.
 */
export const WorksWithoutRequestCounter = () =>
  SetMetadata(WORKS_WITHOUT_COUNTER, true);

@Injectable()
export class ThrottlerBehindProxyGuard extends ThrottlerGuard {
  private _saidCounterAway = 0;

  public override async canActivate(
    context: ExecutionContext
  ): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const { url, method, body } = request;

    // Signing in: a right password never counts.
    if (
      this.reflector.getAllAndOverride<boolean | undefined>(
        countsOnlyFailures,
        [context.getHandler(), context.getClass()]
      )
    ) {
      await limitFailedSignIns(
        await this.getTracker(request),
        context.switchToHttp().getResponse<Response>()
      );
      return true;
    }

    if (
      method === 'POST' &&
      url.includes('/copilot/chat') &&
      isCopilotMetadataQuery(body)
    ) {
      return true;
    }

    // Public posting API (existing behaviour).
    if (method === 'POST' && url.includes('/public/v1/posts')) {
      return super.canActivate(context);
    }

    // Authentication endpoints — enforce throttling to stop brute-force and
    // abuse. register/forgot carry their own @Throttle limits; other
    // /auth POSTs fall back to the global default limit. These are
    // unauthenticated, so getTracker buckets them by client IP.
    if (method === 'POST' && url.includes('/auth/')) {
      return super.canActivate(context);
    }

    // Routes carrying an explicit @Throttle() — the expensive AI/media/render
    // endpoints — are enforced with their own limit+ttl (the decorator
    // overrides the global default per route).
    const hasExplicitThrottle =
      this.reflector.getAllAndOverride<number | undefined>(
        THROTTLER_LIMIT_DEFAULT,
        [context.getHandler(), context.getClass()]
      ) !== undefined;
    if (hasExplicitThrottle) {
      try {
        return await super.canActivate(context);
      } catch (err) {
        // Over the limit, or any other answer the guard chose to give.
        if (err instanceof HttpException) {
          throw err;
        }
        const open = this.reflector.getAllAndOverride<boolean | undefined>(
          WORKS_WITHOUT_COUNTER,
          [context.getHandler(), context.getClass()]
        );
        if (!open) {
          throw err;
        }
        if (Date.now() - this._saidCounterAway > 60_000) {
          this._saidCounterAway = Date.now();
          console.error(
            `[throttle] the request counter did not answer (${
              (err as Error)?.message || err
            }); ${method} ${url.split('?')[0]} is let through uncounted`
          );
        }
        return true;
      }
    }

    // Everything else is intentionally not throttled.
    return true;
  }

  protected override async getTracker(
    req: Record<string, any>
  ): Promise<string> {
    // Authenticated routes carry an org context — keep the per-org buckets.
    if (req?.org?.id) {
      return (
        req.org.id + '_' + (req.url.indexOf('/posts') > -1 ? 'posts' : 'other')
      );
    }

    // Unauthenticated routes (auth endpoints): bucket by client IP. Requests
    // pass the ALB, then nginx in the app container; nginx forwards the ALB's
    // X-Forwarded-For unchanged (var/docker/nginx.conf), so the header ends
    // with the client address the ALB saw. No express `trust proxy`, so read
    // that header, falling back to the socket address.
    //
    // Take the LAST entry, not the first. X-Forwarded-For is append-only: each
    // hop adds what it saw, so the tail is the ALB's own observation and
    // everything before it is whatever the client chose to send. If nginx ever
    // appends again, the tail becomes the ALB node and all anonymous users on
    // that node share one bucket. Reading index 0 handed the bucket key to the
    // caller: sending `X-Forwarded-For: <anything>` produced a fresh bucket on
    // every request and the per-IP limits on login, register and forgot
    // stopped applying. Reaching the app without going through the ALB is not
    // possible: the security group only accepts port 5000 from the load
    // balancer's own group, and a request that arrives with no header at all
    // still falls through to the socket address below.
    const ip =
      clientIpFromForwardedFor(req.headers?.['x-forwarded-for'] as string) ||
      req.ip ||
      req.socket?.remoteAddress ||
      'unknown';
    return 'ip_' + ip;
  }
}
