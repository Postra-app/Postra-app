import { NextRequest } from 'next/server';
import { proxy } from './proxy';

const signedOut = (path: string) =>
  proxy(new NextRequest(new URL(path, 'https://app.postra.pl')));

describe('proxy - signed-out redirects', () => {
  it('keeps the OAuth consent request so login returns to it', async () => {
    const path =
      '/oauth/authorize?client_id=abc&response_type=code&redirect_uri=https%3A%2F%2Fexample.com%2Fcb&state=s1';
    const location = new URL((await signedOut(path)).headers.get('location')!);
    expect(location.pathname).toBe('/auth');
    expect(location.searchParams.get('returnUrl')).toBe(path);
  });

  it('sends other pages to /auth as before', async () => {
    const location = new URL(
      (await signedOut('/launches')).headers.get('location')!
    );
    expect(location.pathname).toBe('/auth');
    expect(location.searchParams.get('returnUrl')).toBeNull();
  });
});

// A browser can keep the session cookie with no value after it was told to
// delete it. Taken for a session, /auth sent it to the calendar and the
// calendar's 401 sent it back, round and round after signing out.
describe('proxy - a session cookie with no value', () => {
  const emptyCookie = (path: string) =>
    proxy(
      new NextRequest(new URL(path, 'https://app.postra.pl'), {
        headers: { cookie: 'auth=' },
      })
    );

  it('opens the sign-in page instead of the calendar', async () => {
    const res = await emptyCookie('/auth/login?deleted=1');
    expect(res.headers.get('location')).toBeNull();
  });

  it('sends the calendar to sign in', async () => {
    const location = new URL(
      (await emptyCookie('/launches')).headers.get('location')!
    );
    expect(location.pathname).toBe('/auth');
  });
});

// Upstream b958c5d59 (adapted): the invitation link lives 1 hour
// (organization.service.ts), but the cookie that carries it through sign-up
// lived 15 minutes, so a slower sign-up lost the invitation.
describe('proxy - invitation cookie', () => {
  it('keeps the invitation for as long as the link is valid', async () => {
    const before = Date.now();
    const res = await signedOut('/auth?org=invite-token');
    const cookie = res.cookies.get('org');
    expect(cookie?.value).toBe('invite-token');
    const expires = new Date(cookie!.expires as any).getTime();
    expect(expires - before).toBeGreaterThanOrEqual(60 * 60 * 1000 - 5000);
  });

  // Right after a password login the browser reloads the page,
  // and in the same moment Next.js prefetches the links on the sign-in page
  // (/auth/forgot, /auth/register) with the new session cookie. The prefetch
  // reached the invitation branch first, which cleared the cookie in a
  // response nobody follows, so the reload found no invitation and the
  // person landed in their own calendar.
  const signedInWithInvitation = (path: string, fetchMode?: string) => {
    const headers = new Headers({ cookie: 'auth=session; org=invite-token' });
    if (fetchMode) headers.set('sec-fetch-mode', fetchMode);
    return proxy(
      new NextRequest(new URL(path, 'https://app.postra.pl'), { headers })
    );
  };

  it('a prefetch after the login leaves the invitation for the page load', async () => {
    const res = await signedInWithInvitation('/auth/forgot', 'cors');
    expect(res.headers.get('location')).toBeNull();
    expect(res.cookies.get('org')).toBeUndefined();
  });

  it('the page load after the login asks to join and uses the invitation up', async () => {
    const res = await signedInWithInvitation('/', 'navigate');
    const location = new URL(res.headers.get('location')!);
    expect(location.pathname).toBe('/join');
    expect(location.searchParams.get('org')).toBe('invite-token');
    expect(res.cookies.get('org')?.value).toBe('');
  });

  it('a browser without fetch metadata still gets the question', async () => {
    const res = await signedInWithInvitation('/');
    expect(new URL(res.headers.get('location')!).pathname).toBe('/join');
  });
});

// Cookies were set for the whole domain (.postra.co.uk), so the
// session token reached every subdomain, the status page on GitHub Pages
// among them. They are host-only now; signing out also expires the
// domain-wide `auth` a browser may still hold.
describe('proxy - cookies stay on the app host', () => {
  const frontendUrl = process.env.FRONTEND_URL;
  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://app.postra.co.uk';
  });
  afterAll(() => {
    process.env.FRONTEND_URL = frontendUrl;
  });

  const setCookies = (res: Response) =>
    (res.headers as any).getSetCookie() as string[];

  it('signing out clears the host-only auth and the domain-wide leftover', async () => {
    const res = await proxy(
      new NextRequest(new URL('/auth/logout', 'https://app.postra.co.uk'))
    );
    const auth = setCookies(res).filter((c) => c.startsWith('auth='));
    expect(auth.some((c) => !/domain=/i.test(c))).toBe(true);
    expect(auth.some((c) => /domain=\.postra\.co\.uk/i.test(c))).toBe(true);
  });

  it('keeps the invitation on the app host', async () => {
    const res = await signedOut('/auth?org=invite-token');
    const org = setCookies(res).find((c) => c.startsWith('org='));
    expect(org).toBeDefined();
    expect(org).not.toMatch(/domain=/i);
  });
});

// With sign-ups closed only the plain sign-up page goes to login; the way
// back from Google keeps its code, so an existing Google account signs in.
describe('proxy - sign-ups closed', () => {
  const before = process.env.DISABLE_REGISTRATION;
  beforeEach(() => {
    process.env.DISABLE_REGISTRATION = 'true';
  });
  afterAll(() => {
    process.env.DISABLE_REGISTRATION = before;
  });

  it('still sends the sign-up page to login', async () => {
    const res = await signedOut('/auth/register');
    expect(new URL(res.headers.get('location')!).pathname).toBe('/auth/login');
  });

  it('lets the invitation link from the admin panel through', async () => {
    const res = await signedOut('/auth/register?invite');
    expect(res.headers.get('location')).toBeNull();
  });

  // The login page has no sign-up link while sign-ups are closed, so someone
  // invited to a team and without an account had nowhere to go.
  it('an invitation to a team lands on the login page that offers sign-up', async () => {
    const res = await signedOut('/auth?org=invite-token');
    const location = new URL(res.headers.get('location')!);
    expect(location.pathname + location.search).toBe('/auth/login?invited=1');
    expect(res.cookies.get('org')?.value).toBe('invite-token');
  });

  it('lets the way back from Google through, code and all', async () => {
    const res = await signedOut(
      '/auth/register?provider=google&code=4%2Fabc&state=s1'
    );
    expect(res.headers.get('location')).toBeNull();
  });
});
