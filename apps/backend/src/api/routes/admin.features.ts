import { HttpException } from '@nestjs/common';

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
