import { declinedAtPlatform, returnedWithNothing } from './connect.declined';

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

// Safari on an iPhone reopened /integrations/social/youtube with no query at
// all, and the page showed "state should not be null or undefinedstate must
// be a stringcode should not be null or undefined..." under "Could not add
// provider".
describe('a visit to the return address with nothing from the platform', () => {
  it('knows an address with no query', () => {
    expect(returnedWithNothing({})).toBe(true);
    expect(returnedWithNothing(undefined)).toBe(true);
  });

  it('does not count our own markers as an answer', () => {
    expect(returnedWithNothing({ onboarding: 'true' })).toBe(true);
    expect(returnedWithNothing({ refresh: 'channel-1' })).toBe(true);
  });

  it.each([
    [{ code: 'c', state: 's' }],
    [{ state: 's' }],
    [{ error: 'access_denied' }],
    [{ denied: 'request-token-1' }],
    [{ oauth_token: 't', oauth_verifier: 'v' }],
  ])('leaves a real answer alone: %j', (params) => {
    expect(returnedWithNothing(params)).toBe(false);
  });
});
