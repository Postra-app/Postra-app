import type { BrowserFeature } from '@gitroom/nestjs-libraries/feature-events/feature.catalog';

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
  // How long before it was sent the event happened, when it had to wait.
  agoMs?: number;
}

type Sender = (events: BrowserFeatureEvent[]) => Promise<unknown>;

const BATCH = 20;
const DELAY_MS = 2000;
// An event that is not worth a request of its own (a screen coming up) goes
// with the next one that is, or after this long. One request per screen ran
// into the API's limit for a busy tab.
const QUIET_DELAY_MS = 30_000;
// Sent this soon after it happened, an event needs no "how long ago".
const FRESH_MS = 3000;
const MAX_QUEUE = 200;

let sender: Sender | undefined;
const queue: (BrowserFeatureEvent & { at: number })[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
// Whether the running timer is the long one of a quiet event.
let timerIsQuiet = false;

export const flushFeatureEvents = () => {
  if (timer) {
    clearTimeout(timer);
    timer = undefined;
  }
  if (!sender) return;
  const now = Date.now();
  while (queue.length) {
    const batch = queue.splice(0, BATCH).map(({ at, ...event }) => ({
      ...event,
      ...(now - at > FRESH_MS
        ? { agoMs: Math.min(3_600_000, Math.round(now - at)) }
        : {}),
    }));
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
  extra: { code?: string; startedAt?: number; quiet?: boolean } = {}
) => {
  try {
    if (queue.length >= MAX_QUEUE) queue.shift();
    queue.push({
      at: Date.now(),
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
    } else if (extra.quiet) {
      if (!timer) {
        timer = setTimeout(flushFeatureEvents, QUIET_DELAY_MS);
        timerIsQuiet = true;
      }
    } else if (!timer || timerIsQuiet) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(flushFeatureEvents, DELAY_MS);
      timerIsQuiet = false;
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

// Only words we wrote ourselves go into a code. An address can carry
// anything in a segment (a mistyped link with an email in it, a token
// without digits), so a segment is kept only when it is a plain lowercase
// word; everything else becomes ":x".
const PLAIN_WORD = /^[a-z]+(-[a-z]+)*$/;

/**
 * The first parts of the app's own addresses (the folders under app/; the
 * list is checked against them in not-found.report.spec.ts). A page address
 * keeps only these: what somebody typed after them is theirs, not ours.
 */
export const APP_SEGMENTS: ReadonlySet<string> = new Set([
  'activate',
  'admin',
  'agents',
  'ai-usage',
  'cost-margin',
  'analytics',
  'announcements',
  'api',
  'audit',
  'auth',
  'authorize',
  'autopost',
  'billing',
  'channels',
  'connect',
  'dashboards',
  'delete-account',
  'err',
  'errors',
  'features',
  'forgot',
  'growth',
  'health',
  'help',
  'integrations',
  'join',
  'launches',
  'login',
  'login-required',
  'media',
  'modal',
  'oauth',
  'organizations',
  'p',
  'plugs',
  'register',
  'review',
  'settings',
  'social',
  'stats',
  'studio',
  'subscriptions',
  'third-party',
  'two-factor',
  'uploads',
  'users',
  'well-known',
  'apple-app-site-association',
  'assetlinks',
]);

const segmentsOf = (url: string) =>
  url
    .split(/[?#]/)[0]
    .replace(/^https?:\/\/[^/]+/, '')
    .split('/')
    .filter(Boolean)
    .slice(0, 8);

/** A page of the app: "/p/cmh2x9k1z0001abcd/alice@example.com" -> "/p/:x/:x". */
export const pageOf = (pathname: string) =>
  '/' +
  segmentsOf(pathname)
    .map((seg) => (APP_SEGMENTS.has(seg) ? seg : ':x'))
    .join('/');

/**
 * A route of the API: "/posts/cmh2x9k1z0001abcd?x=1" -> "/posts/:x". The
 * API's paths are built by our code from route words and ids, so a short
 * plain word is a route word; ids, tokens and anything else are not kept.
 */
const routeOf = (url: string) =>
  '/' +
  segmentsOf(url)
    .map((seg) => (PLAIN_WORD.test(seg) && seg.length <= 24 ? seg : ':x'))
    .join('/');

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

/**
 * An error message was shown to the customer on this page. The text is not
 * sent; where we know why, the reason goes along as a code of our own.
 */
export const reportErrorShown = (pathname: string, reason?: string) =>
  reportFeature('ui.error.shown', 'rejected', {
    code: pageOf(pathname) + (reason ? `.${reason}` : ''),
  });

/**
 * A message that something worked was shown. With it a session's timeline
 * tells whether what somebody tried after an error went through.
 */
export const reportMessageShown = (pathname: string, reason: string) =>
  reportFeature('ui.message.shown', 'ok', {
    code: `${pageOf(pathname)}.${reason}`,
    quiet: true,
  });

/** The app rendered "Page not found" for this address. */
export const reportPageNotFound = (pathname: string) =>
  reportFeature('page.not_found', 'rejected', { code: pageOf(pathname) });

// Pages somebody sees without being signed in (sign-in and sign-up, a post
// shared for preview or review): there is no account to put a timeline on,
// and the API would refuse the report.
const SIGNED_OUT_PAGES = /^\/(auth|p|review|activate)(\/|$)/;
export const isSignedOutPage = (pathname: string) =>
  SIGNED_OUT_PAGES.test(pathname);

// The screen that is up now and since when, for the session's timeline.
let shown: { page: string; since: number } | undefined;

/**
 * A screen of the app came up (a route change, or the tab looked at again).
 * The same screen twice in a row is one visit.
 */
export const reportPageShown = (pathname: string, now = Date.now()) => {
  const page = pageOf(pathname);
  if (shown?.page === page) return;
  shown = { page, since: now };
  // Not a request of its own: it goes with the next event or with the leave.
  reportFeature('page.view', 'ok', { code: page, quiet: true });
};

/**
 * The tab was hidden or closed: says which screen was up last and for how
 * long, and sends at once, because nothing may run after this.
 */
export const reportPageHidden = () => {
  if (!shown) return;
  reportFeature('page.left', 'ok', { code: shown.page, startedAt: shown.since });
  shown = undefined;
  flushFeatureEvents();
};
