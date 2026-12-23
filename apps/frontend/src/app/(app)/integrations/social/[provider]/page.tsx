import { ContinueIntegration } from '@gitroom/frontend/components/launches/continue.integration';
import { returnedWithNothing } from '@gitroom/frontend/components/launches/connect.declined';
import { TiktokCommentsReturn } from '@gitroom/frontend/components/launches/tiktok.comments.return';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function Page(
  props: {
    params: Promise<{
      provider: string;
    }>;
    searchParams: Promise<any>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;

  const {
    provider
  } = params;

  // Nothing came back from a platform (a tab the browser reopened on its
  // own): there is no connection to finish, so back to the calendar, which
  // sends a signed-out visitor to sign in.
  if (returnedWithNothing(searchParams)) {
    redirect('/launches');
  }

  // Connecting Google to a signed-in account from Settings → Sign-in
  // methods: its state starts with `auth-link-` (and so with `auth-` too),
  // and the code goes back to Settings, which finishes it.
  if (
    typeof searchParams?.state === 'string' &&
    searchParams.state.startsWith('auth-link-')
  ) {
    const back = new URLSearchParams({ connect: 'google' });
    if (typeof searchParams?.code === 'string') {
      back.set('code', searchParams.code);
      back.set('state', searchParams.state);
    }
    redirect(`/settings?${back.toString()}`);
  }

  // Google *login* shares this redirect URI with the YouTube channel flow.
  // The auth flow stamps its CSRF state with an `auth-` prefix (channel
  // states are uuids) — route it to register/login instead of channel-connect.
  if (
    typeof searchParams?.state === 'string' &&
    searchParams.state.startsWith('auth-') &&
    searchParams?.code
  ) {
    redirect(
      `/auth/register?provider=google&code=${encodeURIComponent(
        searchParams.code
      )}&state=${encodeURIComponent(searchParams.state)}`
    );
  }

  // The same sign-in cancelled at Google (`?error=access_denied`, no code)
  // ended on "Could not add provider" with no way back to signing in, and
  // counted as a failed channel connection. Back to the sign-in page.
  if (
    typeof searchParams?.state === 'string' &&
    searchParams.state.startsWith('auth-') &&
    !searchParams?.code
  ) {
    redirect('/auth/login');
  }

  // Not a channel being connected: a TikTok channel's owner coming back from
  // the second authorization that turns first comment on.
  if (provider === 'tiktok-business') {
    return (
      <TiktokCommentsReturn
        code={typeof searchParams?.code === 'string' ? searchParams.code : ''}
        state={typeof searchParams?.state === 'string' ? searchParams.state : ''}
      />
    );
  }

  // Signed in means the cookie has a value. A browser can hold `auth` with
  // none (one that keeps a cookie it was told to delete), and the name alone
  // sent a client without an account from "Channel Connected!" to the
  // calendar, which sent them to sign in.
  const get = (await cookies()).get('auth');
  return <ContinueIntegration searchParams={searchParams} provider={provider} logged={!!get?.value} />;
}
