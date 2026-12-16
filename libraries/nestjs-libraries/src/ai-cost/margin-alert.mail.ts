import { MarginRow, MarginSettings } from '@gitroom/nestjs-libraries/ai-cost/ai-cost';

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const table = (head: string[], rows: string[][]) =>
  `<table cellpadding="6" border="1" style="border-collapse:collapse"><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${rows
    .map((cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`)
    .join('')}</table>`;

/** The margin guard's mail to Postra administrators (internal, English). */
export const marginAlertMail = (
  rows: MarginRow[],
  report: MarginSettings & { days: number; unknownModels: string[] }
) => {
  const subject = `Postra margin guard: AI cost of ${rows.length} organisation${rows.length === 1 ? '' : 's'} to look at`;
  const paying = rows.filter((r) => r.share !== null);
  const free = rows.filter((r) => r.share === null);
  const plan = (r: MarginRow) => `${r.tier ?? 'no plan'}${r.kind === 'TRIAL' ? ' (trial)' : ''}`;
  const parts = [`<p>AI cost over the last ${report.days} days, at $${report.usdPerGbp} to £1. Nobody was blocked.</p>`];
  if (paying.length) {
    parts.push(
      `<p>Over ${Math.round(report.threshold * 100)}% of what the customer pays:</p>`,
      table(
        ['Organisation', 'Plan', 'Pays / month', 'AI cost', 'Share'],
        paying.map((r) => [escape(r.name), plan(r), `£${r.paysGbp.toFixed(2)}`, `£${r.costGbp.toFixed(2)}`, `<b>${Math.round(r.share! * 100)}%</b>`])
      )
    );
  }
  if (free.length) {
    parts.push(
      `<p>Paying nothing, and over £${report.freeLimitGbp}:</p>`,
      table(
        ['Organisation', 'Plan', 'AI cost'],
        free.map((r) => [escape(r.name), plan(r), `<b>£${r.costGbp.toFixed(2)}</b>`])
      )
    );
  }
  if (report.unknownModels.length) {
    parts.push(`<p>Models without a price (counted as the dearest): ${report.unknownModels.map(escape).join(', ')}.</p>`);
  }
  parts.push('<p>All customers: Admin → Cost &amp; margin.</p>');
  return { subject, html: parts.join('\n') };
};
