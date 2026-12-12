import type { BrowserFeature } from '@gitroom/nestjs-libraries/feature-events/feature.catalog';
import { routeTemplate } from './plausible.event';

/**
 * Whether a step that ends in the browser worked: a Studio export, a
 * download, a file going straight to storage, a screen that fell over. Sent
 * in small batches to POST /telemetry/events by <FeatureReporter />, and
 * from there into the same feature events as everything the API records.
 *
 * Never throws and never waits: reporting must not touch the feature.
 */
export interface BrowserFeatureEvent {
  feature: BrowserFeature;
  outcome: 'ok' | 'rejected' | 'failed';
  code?: string;
  durationMs?: number;
}

type Sender = (events: BrowserFeatureEvent[]) => Promise<unknown>;

const BATCH = 20;
const DELAY_MS = 2000;
const MAX_QUEUE = 200;

let sender: Sender | undefined;
const queue: BrowserFeatureEvent[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

export const flushFeatureEvents = () => {
  if (timer) {
    clearTimeout(timer);
    timer = undefined;
  }
  if (!sender) return;
  while (queue.length) {
    const batch = queue.splice(0, BATCH);
    try {
      sender(batch).catch((): undefined => undefined);
    } catch {
      /* the next batch still goes */
    }
  }
};

export const setFeatureReporter = (next: Sender | undefined) => {
  sender = next;
  if (sender && queue.length) flushFeatureEvents();
};

/** A code from an error: its name, never its message. */
export const codeOfError = (error: unknown) => {
  const name =
    error && typeof error === 'object'
      ? (error as { name?: unknown }).name
      : undefined;
  return (typeof name === 'string' && name ? name : 'Error')
    .replace(/[^A-Za-z0-9_.:-]/g, '_')
    .slice(0, 120);
};

export const reportFeature = (
  feature: BrowserFeature,
  outcome: BrowserFeatureEvent['outcome'],
  extra: { code?: string; startedAt?: number } = {}
) => {
  try {
    if (queue.length >= MAX_QUEUE) queue.shift();
    queue.push({
      feature,
      outcome,
      ...(extra.code
        ? { code: extra.code.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 120) }
        : {}),
      ...(extra.startedAt !== undefined
        ? {
            durationMs: Math.max(
              0,
              Math.min(3_600_000, Math.round(Date.now() - extra.startedAt))
            ),
          }
        : {}),
    });
    if (queue.length >= BATCH) {
      flushFeatureEvents();
    } else if (!timer) {
      timer = setTimeout(flushFeatureEvents, DELAY_MS);
    }
  } catch {
    /* never in the way */
  }
};

// A page that is being left cancels its requests, and each cancelled request
// looks like a network failure. FeatureReporter says when the page leaves
// (and when it is shown again from the back/forward cache).
let leaving = false;
export const setPageLeaving = (value: boolean) => {
  leaving = value;
};

/** "/posts/cmh2x9k1z0001abcd?x=1" -> "/posts/:id": no ids, no query. */
const routeOf = (url: string) => {
  const path = url.split(/[?#]/)[0].replace(/^https?:\/\/[^/]+/, '');
  return routeTemplate(path.startsWith('/') ? path : `/${path}`);
};

/**
 * A request of the app that got no answer from the API (customFetch's
 * onUnanswered). The server has no record of it, so this is the only one.
 */
export const reportUnansweredRequest = (request: {
  url: string;
  method: string;
  reason: string;
}) => {
  if (leaving) return;
  // The report itself going unanswered must not make another report.
  if (request.url.includes('/telemetry/events')) return;
  reportFeature('client.request.unanswered', 'failed', {
    code: `${request.reason}:${request.method}:${routeOf(request.url)}`,
  });
};

/** An error message was shown to the customer on this page (no text sent). */
export const reportErrorShown = (pathname: string) =>
  reportFeature('ui.error.shown', 'rejected', {
    code: routeTemplate(pathname),
  });

/** The app rendered "Page not found" for this address. */
export const reportPageNotFound = (pathname: string) =>
  reportFeature('page.not_found', 'rejected', {
    code: routeTemplate(pathname),
  });
