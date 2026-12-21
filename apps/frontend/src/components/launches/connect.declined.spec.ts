import { declinedAtPlatform } from './connect.declined';

// Cancel on LinkedIn's sign-in page came back as `user_cancelled_login` and
// the page showed LinkedIn's sentence under "Could not add provider".
describe('a connection the customer cancelled at the platform', () => {
  it.each(['access_denied', 'user_cancelled_login', 'user_cancelled_authorize'])(
    'knows %s as a cancel',
    (error) => expect(declinedAtPlatform({ error })).toBe(true)
  );

  it('knows the cancel of X, which has no error at all', () => {
    expect(declinedAtPlatform({ denied: 'request-token-1' })).toBe(true);
  });

  it('leaves real failures alone', () => {
    expect(declinedAtPlatform({ error: 'server_error' })).toBe(false);
    expect(declinedAtPlatform({ error: 'invalid_scope' })).toBe(false);
    expect(declinedAtPlatform({})).toBe(false);
  });
});
