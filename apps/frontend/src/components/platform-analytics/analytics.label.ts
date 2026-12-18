// The channels name their numbers in English ("Page Impressions", X's
// "IMPRESSION"). The card shows them in the app's language: one key per name,
// the channel's own name when there is no translation.
export const metricLabelKey = (label: string): string =>
  `analytics_metric_${String(label ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')}`;
