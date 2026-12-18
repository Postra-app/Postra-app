// The big number on an analytics card. Counts add up over the days; a rate or
// an average does not: the channel says `average`, and gives the period's value
// in `summary` when it is not the plain mean (clicks / impressions over the
// period, an average weighted by views).
export interface AnalyticsTotalSource {
  data?: Array<{ total: number | string }>;
  average?: boolean;
  summary?: number;
  unit?: 'percent' | 'seconds';
}

const twoDecimals = (value: number) => Math.round(value * 100) / 100;

const seconds = (value: number) => {
  const whole = Math.round(value);
  if (whole < 60) return `${whole}s`;
  const rest = whole % 60;
  return `${Math.floor(whole / 60)}m ${rest < 10 ? '0' : ''}${rest}s`;
};

// In the app's language, not the browser's: "2 656" in Polish, "2,656" in
// English. Polish leaves four-digit numbers ungrouped by default; Postra
// groups them, as its Polish texts do.
const formatNumber = (value: number, locale?: string, digits = 0) =>
  new Intl.NumberFormat(locale || undefined, {
    maximumFractionDigits: digits,
    useGrouping: 'always',
  } as Intl.NumberFormatOptions).format(value);

export const analyticsTotal = (
  item: AnalyticsTotalSource,
  locale?: string
): string => {
  const values = (item?.data || [])
    .map((d) => Number(d.total))
    .filter((v) => Number.isFinite(v));
  const sum = values.reduce((acc, v) => acc + v, 0);
  const rate = item?.average || !!item?.unit;
  const value =
    typeof item?.summary === 'number' && Number.isFinite(item.summary)
      ? item.summary
      : rate
      ? values.length
        ? sum / values.length
        : 0
      : sum;

  if (item?.unit === 'seconds') return seconds(value);
  // A channel from before `unit` sends `average` alone for percentages.
  if (item?.unit === 'percent' || rate)
    return `${formatNumber(twoDecimals(value), locale, 2)}%`;
  return formatNumber(Math.round(value), locale);
};
