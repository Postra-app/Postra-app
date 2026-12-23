import { createHash } from 'crypto';
import { Logger } from '@nestjs/common';
import { trace } from '@opentelemetry/api';
import { Counter, register } from 'prom-client';

/**
 * One customer use of a feature and whether it worked.
 *
 * Recorded by the feature-events interceptor for every catalogued route, by
 * the post workflow when a publish ends, by the AI video jobs and by the
 * assistant's tools. Call sites live in places without Nest DI (repositories
 * the worker shares, tool closures), so they report through this module-level
 * hook and FeatureEventsService plugs the database writer in.
 *
 * What it carries is deliberately small: no post text, no prompt, no URL with
 * a query, no message from a platform. The privacy policy's "system logs ...
 * for service diagnostics, up to 90 days" is what covers it.
 */
export type FeatureOutcome = 'ok' | 'rejected' | 'failed';
export type FeatureClient = 'web' | 'mobile' | 'api' | 'mcp' | 'system';
// Who says so: our server, the customer's browser, or the phone app itself.
export type FeatureSource = 'server' | 'browser' | 'device';

export interface FeatureEvent {
  feature: string;
  outcome: FeatureOutcome;
  code?: string;
  durationMs?: number;
  client: FeatureClient;
  source?: FeatureSource;
  provider?: string;
  // `<system>:<browser>` (browser.kind.ts): a label, never the User-Agent.
  browser?: string;
  // The attempt a step of connecting a channel belongs to (flowOf).
  flow?: string;
  organizationId?: string | null;
  userId?: string | null;
  traceId?: string | null;
  // When it happened, if not now (a browser event that waited to be sent).
  createdAt?: Date;
}

type Sink = (
  event: Required<Pick<FeatureEvent, 'source'>> & FeatureEvent
) => Promise<unknown> | void;

let sink: Sink | undefined;

export const setFeatureEventSink = (next: Sink | undefined) => {
  sink = next;
};

const NAME = /^[a-z0-9_.-]{1,100}$/;
const BROWSER = /^[a-z]{1,10}:[a-z-]{1,30}$/;
const FLOW = /^[a-f0-9]{16}$/;
const CODE_UNSAFE = /[^A-Za-z0-9_.:-]/g;

/** A code is a label: short, plain characters, never a message. */
export const cleanCode = (code?: string) =>
  code ? code.replace(CODE_UNSAFE, '_').slice(0, 120) : undefined;

const metricName = 'postra_feature_events_total';

// The Grafana rule "A feature is failing" and the dashboard "Postra —
// Features" read this. No organisation label: it would make a series per
// customer. The workers have no /metrics of their own, so publishing is
// counted in the database only (and by the Temporal metrics as before).
export const featureEventsCounter =
  (register.getSingleMetric(metricName) as Counter<string> | undefined) ??
  new Counter({
    name: metricName,
    help: 'Customer uses of a feature, by feature, outcome and source',
    labelNames: ['feature', 'outcome', 'source'],
  });

/**
 * Organisations whose events are kept but not counted: test accounts, such as
 * the one an app store signs in with. A store runs every new build on its own
 * phones, often behind a network that refuses requests, and the alert "a
 * feature customers use is failing" is about customers.
 * FEATURE_EVENTS_TEST_ORGS: organisation ids, separated by commas.
 */
const isTestOrganization = (organizationId?: string | null) =>
  !!organizationId &&
  (process.env.FEATURE_EVENTS_TEST_ORGS || '')
    .split(',')
    .some((id) => id.trim() === organizationId);

/**
 * A label for one attempt to connect a channel, the same on every step of
 * it: a hash of the flow's state. The state itself is a one-time secret of
 * the flow and is never kept.
 */
export const flowOf = (state: unknown): string | undefined =>
  typeof state === 'string' && state
    ? createHash('sha256').update(state).digest('hex').slice(0, 16)
    : undefined;

/** The id of the trace the caller runs in, to open it in Tempo. */
export const currentTraceId = (): string | undefined => {
  const context = trace.getActiveSpan()?.spanContext();
  return context && context.traceId !== '00000000000000000000000000000000'
    ? context.traceId
    : undefined;
};

/** Fire-and-forget: recording must never fail or slow the feature itself. */
export const recordFeatureEvent = (event: FeatureEvent) => {
  try {
    const feature = NAME.test(event.feature) ? event.feature : 'invalid';
    const source = event.source ?? 'server';
    const code = cleanCode(event.code);
    const durationMs =
      event.durationMs === undefined
        ? undefined
        : Math.max(0, Math.round(event.durationMs));
    const traceId = event.traceId ?? currentTraceId();

    if (!isTestOrganization(event.organizationId)) {
      featureEventsCounter.inc({ feature, outcome: event.outcome, source });
    }

    if (event.outcome === 'failed') {
      Logger.warn(
        `[feature] ${feature} failed ${code ?? '-'} ${
          durationMs ?? '-'
        }ms client=${event.client}${
          event.provider ? ` provider=${event.provider}` : ''
        } trace=${traceId ?? '-'}`,
        'FeatureEvents'
      );
    }

    const pending = sink?.({
      ...event,
      feature,
      source,
      code,
      durationMs,
      traceId,
      provider: event.provider?.slice(0, 60),
      browser: BROWSER.test(event.browser ?? '') ? event.browser : undefined,
      flow: FLOW.test(event.flow ?? '') ? event.flow : undefined,
    });
    if (pending && typeof (pending as Promise<unknown>).catch === 'function') {
      (pending as Promise<unknown>).catch((): undefined => undefined);
    }
  } catch {
    /* never let bookkeeping break the request */
  }
};

/** HTTP status → outcome. 4xx is the customer's request being refused. */
export const outcomeOfStatus = (status: number): FeatureOutcome =>
  status >= 500 ? 'failed' : status >= 400 ? 'rejected' : 'ok';

/**
 * A stable code for what went wrong: `HTTP_<status>`, then the exception's
 * own code or class when it says more than the status does. Never the
 * message: messages carry ids, names and platform text.
 */
export const codeOf = (status: number, error?: unknown): string | undefined => {
  if (status < 400 && !error) return undefined;
  const base = `HTTP_${status}`;
  if (!error || typeof error !== 'object') return base;
  const e = error as {
    name?: string;
    code?: unknown;
    constructor?: { name?: string };
    getResponse?: () => unknown;
  };
  const response =
    typeof e.getResponse === 'function' ? e.getResponse() : undefined;
  const domain =
    response && typeof response === 'object'
      ? (response as { code?: unknown }).code
      : undefined;
  if (typeof domain === 'string' && domain) return `${base}:${domain}`;
  const name = e.constructor?.name || e.name;
  const generic = new Set([
    'Error',
    'HttpException',
    'BadRequestException',
    'UnauthorizedException',
    'ForbiddenException',
    'NotFoundException',
    'ConflictException',
    'InternalServerErrorException',
    'Object',
  ]);
  const own = typeof e.code === 'string' ? `:${e.code}` : '';
  return name && !generic.has(name) ? `${base}:${name}${own}` : `${base}${own}`;
};
