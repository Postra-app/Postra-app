import { marginAlertMail } from '@gitroom/nestjs-libraries/ai-cost/margin-alert.mail';

const report = { days: 30, usdPerGbp: 1.34, threshold: 0.7, freeLimitGbp: 5, unknownModels: ['gpt-x'] };
const paying = { organizationId: 'o', name: '<b>Evil & Co</b>', tier: 'STANDARD', kind: 'PAID' as const, paysGbp: 19, costUsd: 19.5, costGbp: 14.55, share: 0.766, alert: true };
const free = { organizationId: 'f', name: 'Guest', tier: 'PRO', kind: 'TRIAL' as const, paysGbp: 0, costUsd: 8, costGbp: 5.97, share: null as number | null, alert: true };

describe('margin guard mail', () => {
  it('lists a paying organisation with its share, and escapes names', () => {
    const { subject, html } = marginAlertMail([paying], report);
    expect(subject).toBe('Postra margin guard: AI cost of 1 organisation to look at');
    expect(html).toContain('&lt;b&gt;Evil &amp; Co&lt;/b&gt;');
    expect(html).toContain('£19.00');
    expect(html).toContain('£14.55');
    expect(html).toContain('<b>77%</b>');
    expect(html).toContain('gpt-x');
    expect(html).not.toContain('Paying nothing');
  });

  it('lists an organisation that pays nothing apart, by amount', () => {
    const { subject, html } = marginAlertMail([paying, free], report);
    expect(subject).toBe('Postra margin guard: AI cost of 2 organisations to look at');
    expect(html).toContain('Paying nothing, and over £5');
    expect(html).toContain('PRO (trial)');
    expect(html).toContain('<b>£5.97</b>');
  });
});
