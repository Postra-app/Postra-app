import { HttpException } from '@nestjs/common';
import { failuresOnlyFeatures } from '@gitroom/nestjs-libraries/feature-events/feature.catalog';

const FAILURES_ONLY = failuresOnlyFeatures();

/**
 * Each row says whether its feature is recorded only when it fails: the
 * panel shows no success rate for those, and 0% for a feature recorded on
 * every use that never worked.
 */
export const withRecordMode = <T extends { feature: string }>(rows: T[]) =>
  rows.map((row) => ({ ...row, failuresOnly: FAILURES_ONLY.has(row.feature) }));

/** The spans the Features tab offers: an hour, a day, a week, 30 days. */
export const FEATURE_HOURS = [1, 24, 168, 720] as const;

export const parseFeatureHours = (value?: string): number => {
  if (!value) return 24;
  const hours = Number(value);
  if (!(FEATURE_HOURS as readonly number[]).includes(hours)) {
    throw new HttpException(
      `Invalid hours: "${value}" (one of ${FEATURE_HOURS.join(', ')})`,
      400
    );
  }
  return hours;
};

/**
 * Where a trace opens, from TRACE_URL_TEMPLATE (its `{traceId}` replaced).
 * The address of our tracing backend is configuration, not code: without
 * the variable the panel shows the id alone.
 */
export const traceUrl = (traceId?: string | null) => {
  const template = process.env.TRACE_URL_TEMPLATE;
  if (!traceId || !template || !/^[0-9a-f]{32}$/.test(traceId)) return null;
  return template.split('{traceId}').join(traceId);
};

/** How far back "new accounts" reaches in the first-sessions view. */
export const SESSION_DAYS = [1, 3, 7, 14] as const;

export const parseSessionDays = (value?: string): number => {
  if (!value) return 3;
  const days = Number(value);
  if (!(SESSION_DAYS as readonly number[]).includes(days)) {
    throw new HttpException(
      `Invalid days: "${value}" (one of ${SESSION_DAYS.join(', ')})`,
      400
    );
  }
  return days;
};
