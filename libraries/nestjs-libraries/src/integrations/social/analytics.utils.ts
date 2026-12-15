/**
 * Real period-over-period change for an analytics time series: the summed
 * second half of the window vs the first half. Rounded to one decimal.
 * Returns 0 when there is no meaningful baseline (fewer than 2 points, or an
 * all-zero first half with no activity) — the UI hides the trend badge at 0
 * instead of showing a made-up number.
 */
export function percentageChangeFromSeries(
  series: { total: number }[] | undefined
): number {
  if (!series || series.length < 2) {
    return 0;
  }
  // Equal-size halves (odd lengths drop the middle point) so the comparison
  // isn't biased by one half simply containing more days.
  const half = Math.floor(series.length / 2);
  const sum = (slice: { total: number }[]) =>
    slice.reduce((acc, point) => acc + (Number(point.total) || 0), 0);
  const first = sum(series.slice(0, half));
  const second = sum(series.slice(series.length - half));
  if (first <= 0) {
    return second > 0 ? 100 : 0;
  }
  return Math.round(((second - first) / first) * 1000) / 10;
}

/**
 * Change of a level over the window: the last day against the first. For a
 * value that already is a total on each day (followers), where adding up the
 * days would count the same follower once a day. One decimal; 0 without a
 * first value to compare with.
 */
export const percentageChangeOfLevel = (
  series: { total: number }[] | undefined
): number => {
  if (!series || series.length < 2) return 0;
  const first = Number(series[0].total) || 0;
  const last = Number(series[series.length - 1].total) || 0;
  if (first <= 0) return 0;
  return Math.round(((last - first) / first) * 1000) / 10;
};

// A rate or an average over a period: the days weighted by what each day's
// value is taken over (impressions, views), not the plain sum or mean of the
// daily values. `scale` 100 turns a fraction into percent. Two decimals.
export const weightedAverage = (
  days: Array<{ rate: number; weight: number }>,
  scale = 1
): number => {
  const weight = days.reduce((sum, d) => sum + (Number(d.weight) || 0), 0);
  if (!weight) return 0;
  const value =
    days.reduce(
      (sum, d) => sum + (Number(d.rate) || 0) * (Number(d.weight) || 0),
      0
    ) / weight;
  return Math.round(value * scale * 100) / 100;
};

// The trend of a rate, in percentage points: the weighted rate of the second
// half of the window minus that of the first (equal halves, as
// percentageChangeFromSeries). One decimal; 0 without two halves.
export const ratePointChange = (
  days: Array<{ rate: number; weight: number }>,
  scale = 1
): number => {
  if (days.length < 2) return 0;
  const half = Math.floor(days.length / 2);
  const change =
    weightedAverage(days.slice(days.length - half), scale) -
    weightedAverage(days.slice(0, half), scale);
  return Math.round(change * 10) / 10;
};

// Facebook Page insights stamp a daily value with the moment its day ends
// ("end_time", the following midnight in Pacific time), so the value belongs
// to the day before that moment. Labelled with end_time itself, launch day's
// numbers sat under the next day and the day still running showed as a row
// dated tomorrow.
export const dayEndingAt = (endTime: string): string =>
  new Date(new Date(endTime).getTime() - 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
