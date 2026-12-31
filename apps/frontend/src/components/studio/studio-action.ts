import * as Sentry from '@sentry/nextjs';
import type { BrowserFeature } from '@gitroom/nestjs-libraries/feature-events/feature.catalog';
import { isNetworkError } from '@gitroom/helpers/utils/fetch.errors';
import {
  codeOfError,
  reportFeature,
} from '@gitroom/react/helpers/report.feature';

/**
 * What somebody did in Studio and whether it worked.
 *
 * Most of Studio runs in the browser (a trim, a slideshow, a template put on
 * the canvas), so the API never hears of it. Each such action says when it
 * starts and how it ends; one that started and never ended is a tab that was
 * closed, or that ran out of memory, in the middle of it. Only names, times
 * and codes are sent: never a text, a file or its name.
 */
export type StudioAction = Exclude<
  Extract<BrowserFeature, `studio.${string}`>,
  'studio.start' | 'studio.tool.open'
>;

/** An answer of the API that said no. The API has its own record of it. */
export class RefusedAnswer extends Error {
  constructor(public readonly status: number, message?: string) {
    super(message || `HTTP ${status}`);
    this.name = 'RefusedAnswer';
  }
}

// A file this browser cannot read or that is over our limit: the customer is
// told what to do about it, and there is nothing for us to repair.
const ABOUT_THE_FILE: ReadonlySet<string> = new Set([
  'UnsupportedCodecError',
  'UndecodableImageError',
  'ClipTooLongError',
  'VideoTooLargeError',
]);

// A render reports its own failure and then the tool that asked for it
// catches the same error to show the message: one failure, one report.
const reported = new WeakSet<object>();

const refusedStatus = (error: unknown) => {
  const status = (error as { status?: unknown } | undefined)?.status;
  return typeof status === 'number' && status >= 400 ? status : undefined;
};

/**
 * An action failed: its code goes to the feature events, and the exception
 * to Sentry when it is a defect of ours. For a `catch` that shows a message,
 * so that the cause is not lost behind the text.
 */
export const studioFailed = (
  feature: StudioAction,
  error: unknown,
  startedAt?: number
) => {
  if (error && typeof error === 'object') {
    if (reported.has(error)) return;
    reported.add(error);
  }
  const status = refusedStatus(error);
  if (status) {
    reportFeature(feature, 'rejected', { code: `HTTP_${status}`, startedAt });
    return;
  }
  const code = codeOfError(error);
  if (ABOUT_THE_FILE.has(code)) {
    reportFeature(feature, 'rejected', { code, startedAt });
    return;
  }
  if (isNetworkError(error)) {
    reportFeature(feature, 'failed', { code: 'NoConnection', startedAt });
    return;
  }
  reportFeature(feature, 'failed', { code, startedAt });
  Sentry.captureException(error, { tags: { studio_action: feature } });
};

/** An action begins. Exactly one of its endings is reported, the first. */
export const startStudioAction = (feature: StudioAction) => {
  const startedAt = Date.now();
  let ended = false;
  const once = (end: () => void) => {
    if (ended) return;
    ended = true;
    end();
  };
  reportFeature('studio.start', 'ok', { code: feature });
  return {
    ok: () => once(() => reportFeature(feature, 'ok', { startedAt })),
    /** Not done, for a reason that is not a failure of ours. */
    refused: (code: string) =>
      once(() => reportFeature(feature, 'rejected', { code, startedAt })),
    failed: (error: unknown) =>
      once(() => studioFailed(feature, error, startedAt)),
  };
};

/** A tool of Studio came up on the screen; the code is its name. */
export const studioToolOpened = (tool: string) =>
  reportFeature('studio.tool.open', 'ok', { code: tool, quiet: true });
