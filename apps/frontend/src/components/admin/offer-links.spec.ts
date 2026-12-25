import { offerLink, offerState } from './offer-links';

// The admin copies an offer link from the list; a used or expired link has
// nothing to copy.
describe('offer links in the admin list', () => {
  const now = new Date('2027-01-05T10:00:00Z').getTime();

  it('the link opens the UK sign-up page with the code', () => {
    expect(offerLink('https://app.example.com', 'a1b2c3')).toBe(
      'https://app.example.com/auth/register?region=uk&offer=a1b2c3'
    );
  });

  it('waits until its last day, then reads as expired', () => {
    expect(offerState({ consumedAt: null, expiresAt: '2027-01-08T23:59:59.999Z' }, now)).toBe('waiting');
    expect(offerState({ consumedAt: null, expiresAt: '2027-01-05T09:59:59.000Z' }, now)).toBe('expired');
  });

  it('a used link stays used after its last day', () => {
    expect(
      offerState({ consumedAt: '2027-01-03T12:00:00Z', expiresAt: '2027-01-04T23:59:59.999Z' }, now)
    ).toBe('used');
  });
});
