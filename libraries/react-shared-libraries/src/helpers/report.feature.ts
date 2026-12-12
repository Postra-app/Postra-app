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
