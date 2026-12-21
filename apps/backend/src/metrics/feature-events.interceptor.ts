import {
  CallHandler,
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
  RequestMethod,
} from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { trace } from '@opentelemetry/api';
import { Request, Response } from 'express';
import { Observable, catchError, tap, throwError } from 'rxjs';
import {
  featureOfRequest,
  routeKey,
} from '@gitroom/nestjs-libraries/feature-events/feature.catalog';
import { browserKind } from '@gitroom/nestjs-libraries/feature-events/browser.kind';
import {
  codeOf,
  currentTraceId,
  FeatureClient,
  FeatureOutcome,
  flowOf,
  outcomeOfStatus,
  recordFeatureEvent,
} from '@gitroom/nestjs-libraries/feature-events/feature-events.record';

type FeatureRequest = Request & {
  org?: { id?: string };
  user?: { id?: string };
  featureError?: unknown;
  featureOutcome?: { outcome: FeatureOutcome; code?: string };
  featureActor?: FeatureActor;
  featureReadOnly?: boolean;
  featureTracked?: boolean;
};

/**
 * A handler that answers 200 although the feature did not work (the
 * platform refused, the AI returned nothing) says so here, and the recorded
 * outcome follows it instead of the status.
 */
export const markFeatureOutcome = (
  req: unknown,
  outcome: FeatureOutcome,
  code?: string
) => {
  if (req && typeof req === 'object') {
    (req as FeatureRequest).featureOutcome = { outcome, code };
  }
};

/**
 * This call of a recorded route was a read, not a use: it is kept only if it
 * fails. The assistant's route also answers the chat page's own questions
 * (which agents exist, a thread's state), and each of those was counted as
 * a message to the assistant.
 */
export const markFeatureRead = (req: unknown) => {
  if (req && typeof req === 'object') {
    (req as FeatureRequest).featureReadOnly = true;
  }
};

export interface FeatureActor {
  organizationId?: string;
  userId?: string;
  client?: FeatureClient;
  flow?: string;
}

/**
 * Who a use belongs to, on a route that sits outside the session middleware
 * and so has no `req.org`: the return from a platform's sign-in page finds
 * its organisation by the flow's `state`. Without it every connected channel
 * was recorded with no account, and nobody could say whose attempt stopped.
 * Later calls add to earlier ones.
 */
export const markFeatureActor = (req: unknown, actor: FeatureActor) => {
  if (req && typeof req === 'object') {
    const target = req as FeatureRequest;
    target.featureActor = { ...target.featureActor, ...actor };
  }
};

/**
 * Which attempt to connect a channel this step belongs to, from the flow's
 * state, so two attempts of one account at one platform stay apart.
 */
export const markFeatureFlow = (req: unknown, state: unknown) => {
  const flow = flowOf(state);
  if (flow) markFeatureActor(req, { flow });
};

const pathOf = (target: object) => {
  const path = Reflect.getMetadata(PATH_METADATA, target);
  return Array.isArray(path) ? path[0] ?? '' : path ?? '';
};

/** `<METHOD> <controller path>/<route path>`, as the catalog keys it. */
export const routeKeyOf = (context: ExecutionContext) => {
  const handler = context.getHandler();
  const method = Reflect.getMetadata(METHOD_METADATA, handler);
  return routeKey(
    RequestMethod[method ?? RequestMethod.GET],
    `${pathOf(context.getClass())}/${pathOf(handler)}`
  );
};

const clientOf = (req: Request, feature: string): FeatureClient => {
  if (feature.startsWith('billing.webhook.')) return 'system';
  if ((req.path ?? req.url ?? '').startsWith('/public/v1')) return 'api';
  return req.headers?.['x-client'] === 'mobile' ? 'mobile' : 'web';
};

// The platform a channel step is about (`/integrations/social/:integration`
// and its return): the route's own parameter, kept only when it looks like
// one of our provider identifiers, so it can never carry anything else.
const providerOf = (req: Request, feature: string): string | undefined => {
  if (!/^(api\.)?channels\./.test(feature)) return undefined;
  const value = req.params?.integration;
  return typeof value === 'string' && /^[a-z0-9-]{1,40}$/.test(value)
    ? value
    : undefined;
};

/**
 * Starts recording one use of a feature: the route's name from the catalog,
 * and on response `finish` (like the RED histogram, so the status is the
 * one the customer got, after exception filters) its outcome and code, how
 * long it took, who used it and the trace to open in Tempo. Once per
 * request.
 */
const trackFeatureUse = (context: ExecutionContext) => {
  if (context.getType() !== 'http') return;
  const http = context.switchToHttp();
  const req = http.getRequest<FeatureRequest>();
  const res = http.getResponse<Response>();
  if (req.featureTracked) return;
  req.featureTracked = true;

  const resolved = featureOfRequest(routeKeyOf(context), req);
  if (!resolved) return;
  const { feature, record } = resolved;
  const started = performance.now();
  trace.getActiveSpan()?.setAttribute('postra.feature', feature);
  const traceId = currentTraceId();

  res.once('finish', () => {
    const marked = req.featureOutcome;
    const outcome = marked?.outcome ?? outcomeOfStatus(res.statusCode);
    if ((record === 'failures' || req.featureReadOnly) && outcome === 'ok') {
      return;
    }
    const actor = req.featureActor;
    const client = actor?.client ?? clientOf(req, feature);
    recordFeatureEvent({
      feature,
      outcome,
      code: marked?.code ?? codeOf(res.statusCode, req.featureError),
      durationMs: performance.now() - started,
      client,
      provider: providerOf(req, feature),
      browser: browserKind(req.headers?.['user-agent'], client),
      flow: actor?.flow,
      organizationId: req.org?.id ?? actor?.organizationId,
      userId: req.user?.id ?? actor?.userId,
      traceId,
    });
  });
};

/**
 * The first global guard (app.module.ts): a request a later guard refuses
 * (the throttle, a plan limit in PoliciesGuard, a route's AccountAgeGuard or
 * TrialAiDailyGuard) never reaches an interceptor, and was a customer's use
 * refused all the same. It only starts the recording; it lets every
 * request through.
 */
@Injectable()
export class FeatureEventsGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    trackFeatureUse(context);
    return true;
  }
}

/**
 * Adds what only the handler knows: the error it threw (for the code) and
 * the outcome on the trace. Starts the recording itself when the guard did
 * not run (a module without it).
 */
@Injectable()
export class FeatureEventsInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    trackFeatureUse(context);
    const http = context.switchToHttp();
    const req = http.getRequest<FeatureRequest>();
    const res = http.getResponse<Response>();
    const span = trace.getActiveSpan();

    return next.handle().pipe(
      tap(() => {
        span?.setAttribute(
          'postra.outcome',
          req.featureOutcome?.outcome ?? outcomeOfStatus(res.statusCode)
        );
      }),
      catchError((error) => {
        req.featureError = error;
        const status =
          error instanceof HttpException ? error.getStatus() : 500;
        span?.setAttribute('postra.outcome', outcomeOfStatus(status));
        return throwError(() => error);
      })
    );
  }
}
