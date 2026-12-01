// Ties a sign-in with Google/GitHub/… to the browser that started it; see
// AuthService.oauthLink.
export const OAUTH_STATE_COOKIE = 'postra_oauth';

// The same for connecting a provider from Settings (AuthService.connectLink):
// a cookie of its own, so a sign-in started in another tab does not replace it.
export const OAUTH_CONNECT_COOKIE = 'postra_oauth_connect';

// Nothing in the page reads it, so it is HttpOnly in every mode; only
// `secure` waits for HTTPS (NOT_SECURED is plain-http local development).
export const oauthStateCookieOptions = () => ({
  path: '/',
  maxAge: 600 * 1000,
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: !process.env.NOT_SECURED,
});
