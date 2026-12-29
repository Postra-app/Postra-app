import { readFileSync } from 'fs';
import { join } from 'path';

// A subscription is a service: the 14-day right to cancel ends only once the
// service has been fully provided (UK Consumer Contracts Regulations 2013,
// reg. 36(2); Directive 2011/83/EU, art. 16(a)). The checkbox used to say it
// ends when the service starts, which is the rule for digital content.
const LOCALES = join(
  __dirname,
  '../../../../../libraries/react-shared-libraries/src/translation/locales'
);
const ack = (lang: string): string =>
  JSON.parse(readFileSync(join(LOCALES, lang, 'translation.json'), 'utf8'))
    .billing_consent_ack;

describe('the consent given at checkout', () => {
  it.each([
    ['en', 'fully provided', 'pay for the days', 'that payment back in full'],
    ['pl', 'po pełnym wykonaniu usługi', 'zapłacę za okres', 'z powrotem w całości'],
    ['de', 'vollständig erbracht', 'bezahle ich', 'Zahlung vollständig zurück'],
    ['fr', 'entièrement fourni', 'je paierai', 'remboursé en totalité'],
    ['es', 'prestado por completo', 'pagaré', 'ese pago completo'],
  ])('%s: the right ends with full performance, used days are paid, the first payment comes back', (lang, end, pay, back) => {
    expect(ack(lang)).toContain(end);
    expect(ack(lang)).toContain(pay);
    expect(ack(lang)).toContain(back);
  });

  it('falls back to the same English text', () => {
    const page = readFileSync(join(__dirname, 'embedded.billing.tsx'), 'utf8');
    expect(page).toContain(ack('en'));
  });
});
