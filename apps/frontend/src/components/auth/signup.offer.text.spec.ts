import { offerEnded, offerHeading, offerLastDay, offerNote } from './signup.offer.text';

// What the sign-up page says to someone who came through an offer link.
const t = ((_key: string, text: string, values?: Record<string, unknown>) =>
  text.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(values?.[k]))) as any;

describe('the offer on the sign-up page', () => {
  const offer = { plan: 'Business', months: 3, expiresAt: '2027-01-08T23:59:59.999Z' };

  it('says the plan and how long it is free', () => {
    expect(offerHeading(t, offer)).toBe('3 months of Postra Business, free');
    expect(offerHeading(t, { ...offer, months: 1, plan: 'Pro' })).toBe('1 month of Postra Pro, free');
  });

  it('says there is no card and names the last day as the server counts it (UTC)', () => {
    expect(offerLastDay(offer.expiresAt, 'en-GB')).toBe('8 January 2027');
    // The page's language is "en": still day first, not "January 8, 2027".
    expect(offerLastDay(offer.expiresAt, 'en')).toBe('8 January 2027');
    expect(offerLastDay(offer.expiresAt)).toBe('8 January 2027');
    expect(offerLastDay(offer.expiresAt, 'pl')).toBe('8 stycznia 2027');
    expect(offerNote(t, offer, 'en-GB')).toBe('No card needed. This offer ends on 8 January 2027.');
  });

  it('an ended link still points to the usual trial', () => {
    expect(offerEnded(t, 5)).toBe(
      'This offer has ended. You can still try Postra free for 5 days, no card needed.'
    );
  });
});
