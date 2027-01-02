import { NextResponse } from 'next/server';
import { isLogoutPath } from '@gitroom/frontend/components/layout/safe.url';
import type { NextRequest } from 'next/server';
import { legacyCookieDomain } from '@gitroom/helpers/subdomain/subdomain.management';
import { internalFetch } from '@gitroom/helpers/utils/internal.fetch';
import {
  CSP_HEADER,
  NONCE_HEADER,
  newNonce,
  nonceCsp,
} from '@gitroom/frontend/csp';
import acceptLanguage from 'accept-language';
import {
  cookieName,
  COOKIE_DAYS,
  headerName,
  languages,
} from '@gitroom/react/translation/i18n.config';
import { currentMarket, firstLanguage } from '@gitroom/helpers/market/market';
acceptLanguage.languages(languages);

// This function can be marked `async` if using `await` inside
export async function proxy(request: NextRequest) {
  const nextUrl = request.nextUrl;
  // The upstream mobile-WebView bridge (/provider/*, a session JWT taken
  // from ?loggedAuth= in the URL) is gone: Postra's app never used it, and a
  // token in a URL ends up in history, referrers and access logs.
  // Signed in means the cookie has a value. A browser can keep `auth` with none
  // after it was told to delete it (WebKit on Linux does): judged by its name
  // alone, signing out went round between /auth and the calendar.
  const authCookie =
    request.cookies.get('auth')?.value || request.headers.get('auth');
  const lng = request.cookies.has(cookieName)
    ? acceptLanguage.get(request.cookies.get(cookieName).value)
    : firstLanguage(
        currentMarket(),
        acceptLanguage.get(
          request.headers.get('Accept-Language') ||
            request.headers.get('accept-language')
        )
      );

  const requestHeaders = new Headers(request.headers);
  if (lng) {
    requestHeaders.set(headerName, lng);
  }

  // A nonce per page request (csp.ts): on the request for the render, on the
  // response for the browser, which enforces it.
  const nonce = newNonce();
  const csp = nonceCsp(nonce);
  requestHeaders.set(NONCE_HEADER, nonce);
  requestHeaders.set(CSP_HEADER.toLowerCase(), csp);

  const topResponse = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
  topResponse.headers.set(CSP_HEADER, csp);

  if (lng) {
    topResponse.headers.set(cookieName, lng);
    // Only for a page being opened: a prefetch still on its way while somebody
    // picks another language would put the old one back.
    if (
      request.cookies.has(cookieName) &&
      request.headers.get('sec-fetch-dest') === 'document'
    ) {
      topResponse.cookies.set(cookieName, lng, {
        maxAge: COOKIE_DAYS * 24 * 60 * 60,
        path: '/',
        sameSite: 'lax',
      });
    }
  }

  if (nextUrl.pathname.startsWith('/modal/') && !authCookie) {
    return NextResponse.redirect(new URL(`/auth/login-required`, nextUrl.href));
  }

  if (
    nextUrl.pathname.startsWith('/uploads/') ||
    nextUrl.pathname.startsWith('/p/') ||
    // "Ask for approval": the client answering has no account.
    nextUrl.pathname === '/review' ||
    // Invite links are opened by the customer's client, who has no account here.
    nextUrl.pathname.startsWith('/connect/') ||
    // App Links / Universal Links verification. Android and iOS fetch these
    // with no cookies at all, and a redirect is a hard failure for both — the
    // OS treats anything other than a 200 with the file as "not verified" and
    // silently stops opening our links in the app. Measured on production
    // 2026-09-19: /.well-known/assetlinks.json answered 307 to /auth, and so
    // did apple-app-site-association, so verification could never have passed.
    // The matcher below does not exclude these: its extension escape hatch is
    // `[\w-]+\.\w+`, which cannot match a path segment starting with a dot.
    nextUrl.pathname.startsWith('/.well-known/') ||
    nextUrl.pathname.startsWith('/icons/') ||
    // Language-switcher flags (public/flags). The matcher's
    // extension escape only covers a top-level `<name>.<ext>`, so this
    // nested path reached the gate and a signed-out browser got 307 /auth
    // for an SVG (measured after the deploy).
    nextUrl.pathname.startsWith('/flags/') ||
    // The tour film and its poster on the plan page (public/welcome): the
    // same nested-path case, and a film is fetched in ranges, each of which
    // would otherwise pass the whole gate.
    nextUrl.pathname.startsWith('/welcome/')
  ) {
    return topResponse;
  }

  if (
    nextUrl.pathname.startsWith('/integrations/social/') &&
    nextUrl.href.indexOf('state=login') === -1
  ) {
    return topResponse;
  }

  // If the URL is logout, delete the cookie and redirect to login. The path
  // itself: `?next=/auth/logout` in any link signed people out.
  if (isLogoutPath(nextUrl.pathname)) {
    const response = NextResponse.redirect(
      new URL('/auth/login', nextUrl.href)
    );
    response.cookies.set('auth', '', {
      path: '/',
      ...(!process.env.NOT_SECURED
        ? {
            secure: true,
            httpOnly: true,
            sameSite: 'lax',
          }
        : {}),
      maxAge: -1,
    });
    // The domain-wide `auth` from before cookies became host-only too.
    // Appended after the
    // cookies API, which rewrites Set-Cookie and keeps one cookie per name.
    const legacyDomain = legacyCookieDomain();
    if (legacyDomain) {
      response.headers.append(
        'Set-Cookie',
        `auth=; Domain=${legacyDomain}; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0${
          !process.env.NOT_SECURED ? '; Secure; HttpOnly; SameSite=Lax' : ''
        }`
      );
    }
    return response;
  }

  // While sign-ups are closed, /auth/register goes to the login page, except
  // on the way back from Google (or another provider): that page is where an
  // existing account is signed in, and sending it to /auth/login dropped the
  // code, and people who sign in with Google could not get in.
  // A new account is still refused there and by the backend. The link an
  // admin hands out with a promised plan (?invite) opens the form too: the
  // backend lets in only the address the plan was promised to.
  if (
    nextUrl.pathname.startsWith('/auth/register') &&
    process.env.DISABLE_REGISTRATION === 'true' &&
    !nextUrl.searchParams.has('invite') &&
    !(nextUrl.searchParams.get('provider') && nextUrl.searchParams.get('code'))
  ) {
    return NextResponse.redirect(new URL('/auth/login', nextUrl.href));
  }

  const org = nextUrl.searchParams.get('org');
  const url = new URL(nextUrl).search;
  if (!nextUrl.pathname.startsWith('/auth') && !authCookie) {
    // A third-party app sends its user to the consent screen. Without the
    // path the user landed in the app after logging in and the OAuth flow
    // was lost; returnUrl (stored by auth/return.url.component) brings them
    // back to it.
    if (nextUrl.pathname.startsWith('/oauth/authorize')) {
      const login = new URL('/auth', nextUrl.href);
      login.searchParams.set('returnUrl', nextUrl.pathname + nextUrl.search);
      return NextResponse.redirect(login);
    }
    const providers = ['google', 'settings'];
    const findIndex = providers.find((p) => nextUrl.href.indexOf(p) > -1);
    const additional = !findIndex
      ? ''
      : (url.indexOf('?') > -1 ? '&' : '?') +
        `provider=${(findIndex === 'settings'
          ? process.env.POSTRA_GENERIC_OAUTH
            ? 'generic'
            : 'github'
          : findIndex
        ).toUpperCase()}`;
    return NextResponse.redirect(
      new URL(`/auth${url}${additional}`, nextUrl.href)
    );
  }

  /**
   * /admin, refused at the edge.
   *
   * The panel was gated by a client component, which is enough to keep the
   * data in: every /admin/* endpoint asserts the flag server-side, and the
   * layout renders nothing until /user/self resolves, so there was no leak and
   * no flash of content. What did leak was the map — any signed-in account got
   * the route skeleton and the panel's JS chunks, and with them every admin
   * endpoint path, the Sentry, Grafana and CloudWatch identifiers and the
   * dashboard names. Reconnaissance, not access, but free.
   *
   * One backend call, on this prefix only.
   *
   * A failure here must not log anybody out. The catch below this turns a
   * failed internalFetch into a redirect to /auth/logout, which for a wrong
   * answer on this check would throw the admin out of their own session — the
   * same shape as the 403-that-became-a-401 in auth.middleware. So this has
   * its own try/catch and falls through to the client gate, which is exactly
   * where we were before.
   */
  if (nextUrl.pathname.startsWith('/admin')) {
    try {
      const self = await internalFetch('/user/self');
      if (self.ok) {
        const me = await self.json();
        // An administrator without the second step in this session types
        // the authenticator code first, then comes back here.
        if (me?.adminMfaPending && !me?.impersonate) {
          const back = `${nextUrl.pathname}${nextUrl.search}`;
          return NextResponse.redirect(
            new URL(
              `/two-factor?next=${encodeURIComponent(back)}`,
              nextUrl.href
            )
          );
        }
        if (!me?.isSuperAdmin || me?.impersonate) {
          // Same landing page the root redirect uses, so this does not become
          // a second opinion about where "home" is.
          return NextResponse.redirect(
            new URL(
              !!process.env.IS_GENERAL ? '/launches' : '/analytics',
              nextUrl.href
            )
          );
        }
      }
    } catch (err) {
      console.error(
        '[Postra:proxy] /admin check failed, letting the client gate decide',
        err
      );
    }
  }

  // If the url is /auth and the cookie exists, redirect to / — EXCEPT the
  // email-token pages (password reset, account activation, account deletion). Those links are
  // opened from an inbox and must work even when another session is already
  // live in the browser; otherwise this blanket rule bounces the user straight
  // into whatever account that cookie belongs to. The reset/activate token is
  // bound server-side to its own user id, so a stray cookie can't retarget it.
  // The account-deletion link is one too: opened in the account's own
  // browser it would otherwise land in the calendar instead of the button.
  const isEmailTokenPage =
    nextUrl.pathname.startsWith('/auth/forgot') ||
    nextUrl.pathname.startsWith('/auth/activate') ||
    nextUrl.pathname.startsWith('/auth/delete-account');
  if (nextUrl.pathname.startsWith('/auth') && !isEmailTokenPage && authCookie) {
    return NextResponse.redirect(new URL(`/${url}`, nextUrl.href));
  }
  const orgCookieOptions = !process.env.NOT_SECURED
    ? {
        path: '/',
        secure: true,
        httpOnly: true,
        sameSite: 'lax' as const,
      }
    : {};
  if (nextUrl.pathname.startsWith('/auth') && !authCookie) {
    if (org) {
      // While sign-ups are closed the login page has no sign-up link; someone
      // invited to a team and without an account needs one (`invited`), and
      // the backend lets in only the address the invitation was written to.
      const redirect = NextResponse.redirect(
        new URL(
          process.env.DISABLE_REGISTRATION === 'true'
            ? '/auth/login?invited=1'
            : '/',
          nextUrl.href
        )
      );
      redirect.cookies.set('org', org, {
        ...orgCookieOptions,
        // An hour to sign in or sign up. The link itself works for 7 days
        // (TEAM_INVITE_VALID_DAYS) and sets the cookie again when it is
        // opened again.
        expires: new Date(Date.now() + 60 * 60 * 1000),
      });
      return redirect;
    }
    return topResponse;
  }
  try {
    // An invitation opened before logging in waits in the `org` cookie. A
    // password login does not read it, so the person landed in their own
    // calendar and the invitation was lost: ask on /join, once.
    //
    // Only a page load uses it up. Right after the login the page reloads
    // while Next.js prefetches the links on the sign-in page; a prefetch that
    // got here first cleared the cookie in a response nobody follows, and
    // the reload found nothing. Next.js hides its own prefetch
    // headers from the proxy, so the browser's Fetch Metadata tells them
    // apart: a page load is `navigate`, a prefetch or client navigation is
    // `cors`. A browser that sends no Fetch Metadata keeps the old behaviour.
    const invitedTo = request.cookies.get('org')?.value;
    const fetchMode = request.headers.get('sec-fetch-mode');
    const pageLoad = !fetchMode || fetchMode === 'navigate';
    if (!org && invitedTo && pageLoad && nextUrl.pathname !== '/join') {
      const redirect = NextResponse.redirect(
        new URL(`/join?org=${encodeURIComponent(invitedTo)}`, nextUrl.href)
      );
      redirect.cookies.set('org', '', {
        ...orgCookieOptions,
        expires: new Date(0),
      });
      return redirect;
    }
    // An invitation is accepted on a page that asks first. Joining right
    // here let any site send a signed-in person into its organisation, as
    // whichever account the browser happened to hold.
    if (org && nextUrl.pathname !== '/join') {
      return NextResponse.redirect(
        new URL(`/join?org=${encodeURIComponent(org)}`, nextUrl.href)
      );
    }
    if (nextUrl.pathname === '/') {
      return NextResponse.redirect(
        new URL(
          !!process.env.IS_GENERAL ? '/launches' : `/analytics`,
          nextUrl.href
        )
      );
    }

    return topResponse;
  } catch (err) {
    console.error('[Postra:proxy] request failed, redirecting to logout', err);
    return NextResponse.redirect(new URL('/auth/logout', nextUrl.href));
  }
}

// See "Matching Paths" below to learn more
export const config = {
  matcher: '/((?!api/|_next/|_static/|_vercel|[\\w-]+\\.\\w+).*)',
};
