'use client';

import { declinedAtPlatform } from '@gitroom/frontend/components/launches/connect.declined';
import { FC, useCallback, useEffect, useMemo, useState } from 'react';
import {
  CONNECT_CODE_STORED,
  dropConnectCode,
  readConnectCode,
} from '@gitroom/frontend/components/launches/helpers/connect.code';
import { rememberConnectMessage } from '@gitroom/frontend/components/launches/connect.message';
import { platformName } from '@gitroom/frontend/components/launches/platform.name';
import { isNavigableUrl } from '@gitroom/frontend/components/layout/safe.url';
import { HttpStatusCode } from 'axios';
import { useRouter } from 'next/navigation';
import { Button } from '@gitroom/frontend/components/ui/button';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { isFetchHandledError } from '@gitroom/helpers/utils/fetch.errors';
import { continueProviderList } from '@gitroom/frontend/components/new-launch/providers/continue-provider/list';
import { IntegrationContext } from '@gitroom/frontend/components/launches/helpers/use.integration';
import {
  getTimezone,
  newDayjs,
} from '@gitroom/frontend/components/layout/set.timezone';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { useFireEvents } from '@gitroom/helpers/utils/use.fire.events';

interface TwoStepState {
  integrationId: string;
  onboarding: boolean;
  pages: any[];
  returnURL?: string;
  // Several pages of this login can be picked (multiAdd), up to maxNew new
  // ones; pages marked `connected` are channels already and take no slot.
  multiAdd?: boolean;
  maxNew?: number;
  // Whose login this is, and whether the platform failed to list its pages.
  accountName?: string;
  pagesFailed?: boolean;
}

// What the customer sees when there is no app to send them back to (the
// invite link: signed out, no returnURL). Only a real connection may show the
// green "Channel Connected!" screen.
type Outcome =
  | { kind: 'connected' }
  | { kind: 'removed'; message: string }
  | { kind: 'failed'; message: string };

interface SuccessState {
  title?: string;
  message?: string;
}

export const ContinueIntegration: FC<{
  provider: string;
  searchParams: any;
  logged: boolean;
}> = (props) => {
  const { provider, searchParams, logged } = props;
  const { push } = useRouter();
  const t = useT();
  const fetch = useFetch();
  const { extensionId, backendUrl } = useVariables();
  const [error, setError] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [twoStepState, setTwoStepState] = useState<TwoStepState | null>(null);
  const [successState, setSuccessState] = useState<SuccessState | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const fireEvents = useFireEvents();

  // Which platforms fail to connect, and whether people declined or it broke
  // (the message itself can carry account details, so it is not sent).
  useEffect(() => {
    if (!error) return;
    fireEvents('channel_connect_failed', {
      provider,
      reason:
        declinedAtPlatform(searchParams || {}) ? 'declined' : 'failed',
    });
  }, [error, fireEvents, provider, searchParams?.error, searchParams?.denied]);

  // Helper to handle navigation - redirects if logged or returnURL exists, otherwise shows inline
  const navigateOrShow = useCallback(
    (path: string, returnURL: string | undefined, outcome: Outcome) => {
      // The return address is stored from the flow's start and can be
      // anything a member asked for: `javascript:` ran script in whoever
      // finished the connection.
      if (returnURL && isNavigableUrl(returnURL, window.location.origin)) {
        // If returnURL exists, always redirect to it with the path params
        const params = path.includes('?') ? path.split('?')[1] : '';
        push(params ? `${returnURL}?${params}` : returnURL);
      } else if (logged) {
        // If logged in without returnURL, use normal navigation
        push(path);
      } else {
        // If not logged in without returnURL, show the outcome inline
        if (outcome.kind === 'failed') {
          setErrorMessage(outcome.message);
          setError(true);
        } else if (outcome.kind === 'removed') {
          setSuccessState({ title: t('channel_removed', 'Channel removed'), message: outcome.message });
        } else {
          setSuccessState({});
        }
      }
    },
    [logged, push, t]
  );
  const modifiedParams = useMemo(() => {
    if (provider === 'mewe') {
      return {
        state: searchParams.state || '',
        code: searchParams.loginRequestToken || '',
        refresh: searchParams.refresh || '',
      };
    }
    if (provider === 'x') {
      return {
        state: searchParams.oauth_token || '',
        code: searchParams.oauth_verifier || '',
        refresh: searchParams.refresh || '',
      };
    }

    if (provider === 'vk') {
      return {
        ...searchParams,
        state: searchParams.state || '',
        code: searchParams.code + '&&&&' + searchParams.device_id,
      };
    }

    if (provider === 'mewe') {
      const hash =
        typeof window !== 'undefined' ? window.location.hash.substring(1) : '';
      const hashParams = new URLSearchParams(hash);
      return {
        state: hashParams.get('state') || searchParams.state || '',
        code: hashParams.get('loginRequestToken') || '',
        refresh: searchParams.refresh || '',
      };
    }

    // `code=stored`: the credentials typed on Add Channel wait in session
    // storage (see connect.code.ts).
    if (
      searchParams?.code === CONNECT_CODE_STORED &&
      typeof window !== 'undefined'
    ) {
      return {
        ...searchParams,
        code: readConnectCode(searchParams.state || '') || '',
      };
    }

    return searchParams;
  }, []);

  // The code leaves the address once read, so going back or reopening the
  // history does not show it (an older form put the credentials there).
  useEffect(() => {
    if (searchParams?.code === CONNECT_CODE_STORED) {
      dropConnectCode(searchParams.state || '');
    }
    const url = new URL(window.location.href);
    if (url.searchParams.has('code')) {
      url.searchParams.delete('code');
      window.history.replaceState(
        window.history.state,
        '',
        `${url.pathname}${url.search}${url.hash}`
      );
    }
  }, []);

  /**
   * ⛔ A phone could not finish connecting a channel at all.
   *
   * The provider always redirects the *browser* here, and this page then POSTs
   * the callback. That POST needs a Postra session, and the browser on a phone
   * has none: the app signs in with a token in secure storage, not a cookie.
   * Measured on production 2026-09-19 — the POST answered
   * `401 "You must be signed in to connect a channel"`, before the code was
   * ever exchanged, so real consent at the provider changed nothing. A freshly
   * installed app could not connect a single channel, and a store reviewer
   * walks that path in the first minute (Guideline 2.1).
   *
   * ⛔ The session gate is not the bug and must not be relaxed — it is what
   * stops an attacker minting a `state` for their own org and having a victim's
   * channel connected into it. The fix is to let the app finish the exchange
   * with the token it already holds: ask the server whether this flow came from
   * the app, and if so hand `state` and `code` straight back over its scheme
   * and stop. Browser-started flows never take this branch.
   */
  const handOffToApp = useCallback(
    async (params: Record<string, any>) => {
      // `searchParams` can hold arrays for repeated keys, and undefined for the
      // ones a given provider does not send — neither belongs in the URL we
      // hand the app.
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params ?? {})) {
        if (value === undefined || value === null || value === '') continue;
        query.set(key, Array.isArray(value) ? String(value[0]) : String(value));
      }

      const state = query.get('state');
      if (!state) return false;

      // The platform's refusal goes along as its code only (`access_denied`),
      // so the return is recorded as declined; never its description.
      const refusal = /^[A-Za-z0-9_.-]{1,60}$/.test(query.get('error') ?? '')
        ? `&error=${encodeURIComponent(query.get('error')!)}`
        : query.get('error')
        ? '&error=other'
        : '';

      try {
        const response = await fetch(
          `/integrations/social-connect/${provider}/handoff?state=${encodeURIComponent(
            state
          )}${refusal}`
        );
        if (!response.ok) return false;

        const { handoff, url, connected } = await response.json();
        // The app connected the channel already; this is the tab it opened,
        // left behind. Nothing to do here.
        if (connected) {
          setSuccessState({
            message: t(
              'channel_already_connected_app',
              'This channel is already connected. You can go back to the Postra app.'
            ),
          });
          return true;
        }
        if (!handoff || !url) return false;

        query.set('provider', provider);
        window.location.href = `${url}${
          url.includes('?') ? '&' : '?'
        }${query.toString()}`;
        return true;
      } catch {
        // The page is still able to try the normal flow below; a failed lookup
        // must not be the reason a connection dies.
        return false;
      }
    },
    [fetch, provider, t]
  );

  useEffect(() => {
    (async () => {
      // OAuth providers redirect back with `?error=access_denied` (and an
      // `error_description`) when the user declines consent. Surface that
      // instead of POSTing an empty code and showing a generic failure.
      // X (OAuth 1.0a) says it differently: a cancel comes back with only
      // `denied=<request token>`, no `error` and no `oauth_token`, and the
      // page posted an empty state ("This connection attempt has expired").
      const declined = !!searchParams?.denied;
      if (searchParams?.error || searchParams?.error_description || declined) {
        // ⚠️ A refusal has to reach the app too. Before this, the app was told
        // nothing: the browser showed "Could not add provider" and nothing came
        // back over `postra://`, so the app sat on an open tab forever (the
        // app fixed its own side of the same loop).
        if (
          await handOffToApp({
            // On X the request token in `denied` is the flow's state.
            state:
              searchParams.state || modifiedParams?.state || searchParams.denied,
            // A description alone is still a refusal.
            error:
              searchParams.error || (declined ? 'access_denied' : 'other'),
            error_description: searchParams.error_description,
          })
        ) {
          return;
        }

        // A decline gets our sentence: the platform's own description is
        // OAuth jargon ("The resource owner or authorization server denied
        // the request"). Other errors keep it — there it is the only clue.
        setErrorMessage(
          declinedAtPlatform(searchParams)
            ? t('oauth_access_denied', 'You declined the connection request.')
            : searchParams.error_description ||
                t('could_not_add_provider', 'Could not add provider.')
        );
        setError(true);
        return;
      }

      // Started by the native app? Hand the exchange back to it and stop here.
      if (await handOffToApp(modifiedParams)) {
        return;
      }

      // The IANA zone, so the new channel's posting times keep their local
      // time when the clocks change.
      const timezone = getTimezone();

      // Try public endpoint first (handles both public and fallback scenarios)
      let data = await fetch(`/integrations/social-connect/${provider}`, {
        method: 'POST',
        body: JSON.stringify({ ...modifiedParams, timezone }),
      });

      // If public endpoint fails with specific errors, try authenticated endpoint
      if (data.status === HttpStatusCode.BadRequest) {
        // Read a clone: when this is not a retry case, the same response goes
        // on to the error branch below, and a body read twice is empty there —
        // the customer saw "Could not add provider" instead of the backend's
        // "This connection attempt has expired. Please start adding the
        // channel again."
        const errorData = await data
          .clone()
          .json()
          .catch(() => ({}));
        // "Invalid connection type" means this wasn't started as a public flow
        if (
          errorData.message?.includes('Invalid connection type') ||
          errorData.message?.includes('Invalid or expired state')
        ) {
          data = await fetch(`/integrations/social-connect/${provider}`, {
            method: 'POST',
            body: JSON.stringify({ ...modifiedParams, timezone }),
          });
        }
      }

      if (data.status === HttpStatusCode.PreconditionFailed) {
        const { returnURL } = await data.json().catch(() => ({}));
        navigateOrShow(
          `/launches?precondition=true`,
          returnURL,
          {
            kind: 'failed',
            message: t(
              'channel_connected_elsewhere_trial',
              'This channel was already connected to another Postra account, so it cannot be added during a free trial.'
            ),
          }
        );
        return;
      }

      if (data.status === HttpStatusCode.NotAcceptable) {
        const { msg, returnURL } = await data.json();
        rememberConnectMessage(msg);
        navigateOrShow(`/launches?msg=${encodeURIComponent(msg)}`, returnURL, { kind: 'failed', message: msg });
        return;
      }

      if (
        data.status !== HttpStatusCode.Ok &&
        data.status !== HttpStatusCode.Created
      ) {
        const errorData = await data.json().catch(() => ({}));
        // A box unticked on the platform's consent screen: say which
        // platform and what to do.
        if (errorData.code === 'not_enough_scopes') {
          setErrorMessage(
            t(
              'connect_missing_permissions',
              '{{platform}} did not grant every permission Postra needs. Connect again and leave all the boxes ticked.',
              {
                platform: providerDisplayName,
                interpolation: { escapeValue: false },
              }
            )
          );
          setError(true);
          return;
        }
        setErrorMessage(
          errorData.message || errorData.msg || 'Could not add provider'
        );
        setError(true);
        return;
      }

      const {
        inBetweenSteps,
        id,
        onboarding: resOnboarding,
        pages,
        returnURL,
        extensionToken,
        multiAdd,
        maxNew,
        name,
        pagesFailed,
      } = await data.json();
      const onboarding = resOnboarding || searchParams.onboarding === 'true';

      // Store refresh token in extension for background cookie refresh
      if (
        extensionToken &&
        extensionId &&
        typeof chrome !== 'undefined' &&
        chrome?.runtime?.sendMessage
      ) {
        try {
          chrome.runtime.sendMessage(
            extensionId,
            {
              type: 'STORE_REFRESH_TOKEN',
              provider,
              integrationId: id,
              jwt: extensionToken,
              backendUrl,
            },
            () => {}
          );
        } catch {
          // Silently ignore — extension may not be available
        }
      }

      // If it's a two-step provider, show the selection UI inline
      if (inBetweenSteps && !searchParams.refresh) {
        setTwoStepState({
          integrationId: id,
          onboarding,
          pages: pages || [],
          returnURL,
          multiAdd: !!multiAdd,
          maxNew: typeof maxNew === 'number' ? maxNew : undefined,
          // "Channel_…" is ours, for a login that came without a name.
          accountName:
            typeof name === 'string' && !name.startsWith('Channel_')
              ? name
              : undefined,
          pagesFailed: !!pagesFailed,
        });
        return;
      }

      // One message for both flows: which flow ran says nothing about whether
      // the channel is new — a first X connect said "Updated", a Facebook
      // reconnect said "Added".
      navigateOrShow(
        `/launches?added=${provider}&msg=Channel connected${
          onboarding ? '&onboarding=true' : ''
        }`,
        returnURL,
        { kind: 'connected' }
      );
    })().catch((e) => {
      // 403, 429 and 5xx are answered by the app-wide fetch (a toast with
      // the reason) and come back as a rejection; uncaught, "Adding Channel"
      // kept spinning for good. A 403 is not worth retrying, so it says who
      // can add the channel instead of "try again".
      if (isFetchHandledError(e) && e.status === HttpStatusCode.Forbidden) {
        setErrorMessage(
          t(
            'connect_forbidden_ask_owner',
            "This channel can't be added from here. Ask the organization's owner to connect it."
          )
        );
      }
      // The plan's channel limit: the "Payment required" dialog has been
      // answered with "Go to billing" (a new tab); this page says what
      // happened instead of spinning.
      if (isFetchHandledError(e) && e.status === HttpStatusCode.PaymentRequired) {
        setErrorMessage(
          t(
            'connect_plan_limit',
            'This channel was not added: your plan has no room for another channel. Upgrade your plan, then connect it again.'
          )
        );
      }
      setError(true);
    });
  }, []);

  const onSave = useCallback(
    async (data: any) => {
      if (!twoStepState) return;

      setIsSaving(true);

      try {
        // Use public or authenticated endpoint based on the flow
        const endpoint = logged
          ? `/integrations/provider/${twoStepState.integrationId}/connect`
          : `/integrations/public/provider/${twoStepState.integrationId}/connect`;

        const response = await fetch(endpoint, {
          method: 'POST',
          body: JSON.stringify({ ...modifiedParams, ...data }),
        });

        // A refused save (409: the page is connected to another Postra
        // account; 400: a permission missing) set the page-wide error, which
        // the picker drawn on top of it hid: nothing on screen changed. The
        // reason now shows above the list, and the customer can choose again.
        if (
          response.status !== HttpStatusCode.Ok &&
          response.status !== HttpStatusCode.Created
        ) {
          const errorData = await response.json().catch(() => ({}));
          setSaveError(
            errorData.message ||
              t(
                'channel_configuration_failed',
                'Could not save this choice. Please try again.'
              )
          );
          return;
        }
        setSaveError('');

        // Several pages: the answer lists those that could not be added.
        // None added keeps the list open with the reason; some added goes on,
        // saying how many were not.
        if (Array.isArray(data?.pages)) {
          const { failed, saved } = await response.json().catch(() => ({}));
          if (Array.isArray(failed) && failed.length) {
            if (saved === 0 || failed.length >= data.pages.length) {
              setSaveError(
                failed[0]?.error ||
                  t(
                    'channel_configuration_failed',
                    'Could not save this choice. Please try again.'
                  )
              );
              return;
            }
            const warning = t(
              'some_pages_could_not_be_added',
              '{{count}} of the selected pages could not be added: {{error}}',
              {
                count: failed.length,
                error: failed[0]?.error,
                interpolation: { escapeValue: false },
              }
            );
            rememberConnectMessage(warning);
            navigateOrShow(
              `/launches?msg=${encodeURIComponent(warning)}`,
              twoStepState.returnURL,
              { kind: 'failed', message: warning }
            );
            return;
          }
        }

        navigateOrShow(
          `/launches?added=${provider}&msg=Channel connected${
            twoStepState.onboarding ? '&onboarding=true' : ''
          }`,
          twoStepState.returnURL,
          { kind: 'connected' }
        );
      } catch (e) {
        // 403, 429 and 5xx: the app-wide fetch has shown its toast; stay on
        // the list with a line that says nothing was saved.
        setSaveError(
          t(
            'channel_configuration_failed',
            'Could not save this choice. Please try again.'
          )
        );
      } finally {
        setIsSaving(false);
      }
    },
    [twoStepState, fetch, modifiedParams, provider, navigateOrShow, t]
  );

  // The OAuth step already created the channel row; when the picker comes back
  // empty nothing can ever complete it, and it sits in the sidebar with an
  // error badge under the user's own profile name (we store `/me` until the
  // Page or account is chosen). Offer the cleanup here instead of sending them
  // off to find it.
  const onDiscard = useCallback(async () => {
    if (!twoStepState) {
      return;
    }
    try {
      await fetch('/integrations', {
        method: 'DELETE',
        body: JSON.stringify({ id: twoStepState.integrationId }),
      });
    } catch (e) {
      // A courtesy cleanup: if it fails the channel is still removable from the
      // sidebar, so don't strand the user in this dialog.
    }
    navigateOrShow(
      '/launches',
      twoStepState.returnURL,
      { kind: 'removed', message: t('unfinished_channel_removed', 'The unfinished channel was removed.') }
    );
  }, [twoStepState, fetch, navigateOrShow, t]);

  // The wrong account was picked: drop the half-made channel first (it holds
  // a slot of the plan) and open the platform's sign-in again.
  const onRetry = useCallback(async () => {
    if (!twoStepState) {
      return;
    }
    try {
      await fetch('/integrations', {
        method: 'DELETE',
        body: JSON.stringify({ id: twoStepState.integrationId }),
      });
      const response = await fetch(
        `/integrations/social/${provider}${
          twoStepState.onboarding ? '?onboarding=true' : ''
        }`
      );
      const { url } = response.ok ? await response.json() : { url: '' };
      if (url && isNavigableUrl(url, window.location.origin)) {
        window.location.href = url;
        return;
      }
    } catch (e) {
      // The app-wide fetch has shown the reason; the channel list is next.
    }
    push('/launches');
  }, [twoStepState, fetch, provider, push]);

  const Provider = useMemo(() => {
    return (
      continueProviderList[provider as keyof typeof continueProviderList] ||
      null
    );
  }, [provider]);

  const providerDisplayName = useMemo(() => platformName(provider), [provider]);

  // Success state for non-logged users without returnURL
  if (successState) {
    return (
      <div className="flex flex-1 items-center justify-center text-white relative overflow-hidden">
        {/* Background gradient decoration */}
        <div className="absolute inset-0 opacity-30">
          <div className="absolute top-[20%] left-[10%] w-[300px] h-[300px] bg-[#38bdf8] rounded-full blur-[120px]" />
          <div className="absolute bottom-[20%] right-[10%] w-[250px] h-[250px] bg-[#a78bfa] rounded-full blur-[120px]" />
        </div>

        <div className="relative z-10 text-center">
          <div className="w-[80px] h-[80px] mx-auto mb-[24px] rounded-full bg-green-500/20 flex items-center justify-center">
            <svg
              className="w-[40px] h-[40px] text-green-500"
              fill="currentColor"
              viewBox="0 0 20 20"
            >
              <path
                fillRule="evenodd"
                d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                clipRule="evenodd"
              />
            </svg>
          </div>
          <div className="text-[28px] font-semibold mb-[12px]">
            {successState.title || t('channel_connected', 'Channel Connected!')}
          </div>
          <div className="text-[16px] text-gray-400 max-w-[400px]">
            {successState.message ||
              t(
                'channel_connected_description',
                'Your {{provider}} channel has been successfully connected. You can close this window now.',
                { provider: providerDisplayName, interpolation: { escapeValue: false } }
              )}
          </div>
        </div>
      </div>
    );
  }

  // Show the two-step selection UI
  if (twoStepState && Provider) {
    return (
      <div className="flex flex-1 items-center justify-center text-white relative overflow-hidden">
        {/* Background gradient decoration */}
        <div className="absolute inset-0 opacity-30">
          <div className="absolute top-[20%] left-[10%] w-[300px] h-[300px] bg-[#38bdf8] rounded-full blur-[120px]" />
          <div className="absolute bottom-[20%] right-[10%] w-[250px] h-[250px] bg-[#a78bfa] rounded-full blur-[120px]" />
        </div>

        {/* Content */}
        <div className="relative z-10 w-full max-w-[550px] mx-auto px-[20px]">
          <div className="bg-[#1A1919] rounded-[16px] p-[32px] flex flex-col gap-[24px]">
            <div className="flex flex-col gap-[8px] text-center">
              <h1 className="text-[24px] font-semibold">
                {t('configure_your_channel', 'Configure Your Channel')}
              </h1>
              {/* Nothing to select on an empty list; it says so itself. */}
              {!!twoStepState.pages.length && (
                <p className="text-[14px] text-gray-400">
                  {t(
                    'select_the_page_or_account',
                    'Select the {{provider}} page or account you want to connect.',
                    { provider: providerDisplayName, interpolation: { escapeValue: false } }
                  )}
                </p>
              )}
            </div>

            {!!saveError && (
              <div
                role="alert"
                className="rounded-[8px] border border-red-500/40 bg-red-500/10 px-[12px] py-[10px] text-[14px] text-red-200"
              >
                {saveError}
              </div>
            )}

            <IntegrationContext.Provider
              value={{
                date: newDayjs(),
                value: [],
                allIntegrations: [],
                integration: {
                  editor: 'normal',
                  additionalSettings: '',
                  display: '',
                  time: [{ time: 0 }],
                  id: twoStepState.integrationId,
                  type: '',
                  name: '',
                  picture: '',
                  inBetweenSteps: true,
                  changeNickName: false,
                  changeProfilePicture: false,
                  identifier: provider,
                },
              }}
            >
              <Provider
                onSave={onSave}
                initialData={twoStepState.pages}
                isSaving={isSaving}
                // Deleting needs the session; the public connect page (mobile /
                // extension flows) has none, so there it just explains.
                onDiscard={logged ? onDiscard : undefined}
                // Started from another app (a return address): its own start
                // carries things a new sign-in from here would lose.
                onRetry={logged && !twoStepState.returnURL ? onRetry : undefined}
                accountName={twoStepState.accountName}
                loadFailed={twoStepState.pagesFailed}
                allowMultiple={twoStepState.multiAdd}
                maxNew={twoStepState.maxNew}
                connectedIds={twoStepState.pages
                  .filter((page) => page?.connected)
                  .map((page) => String(page.id))}
              />
            </IntegrationContext.Provider>
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-1 items-center justify-center text-white relative overflow-hidden">
        {/* Background gradient decoration */}
        <div className="absolute inset-0 opacity-30">
          <div className="absolute top-[20%] left-[10%] w-[300px] h-[300px] bg-[#38bdf8] rounded-full blur-[120px]" />
          <div className="absolute bottom-[20%] right-[10%] w-[250px] h-[250px] bg-[#a78bfa] rounded-full blur-[120px]" />
        </div>

        <div className="relative z-10 text-center">
          <div className="w-[80px] h-[80px] mx-auto mb-[24px] rounded-full bg-red-500/20 flex items-center justify-center">
            <svg
              className="w-[40px] h-[40px] text-red-500"
              fill="currentColor"
              viewBox="0 0 20 20"
            >
              <path
                fillRule="evenodd"
                d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                clipRule="evenodd"
              />
            </svg>
          </div>
          <div className="text-[28px] font-semibold mb-[12px]">
            {t('could_not_add_provider', 'Could not add provider.')}
          </div>
          <div className="text-[16px] text-gray-400 max-w-[400px]">
            {errorMessage ||
              t(
                'connect_failed_try_again',
                'An error occurred. Please try again.'
              )}
          </div>
          {/* No auto-redirect: the message explains why the connect failed
              (e.g. channel already used by another account) and must stay
              readable until the user leaves on their own. */}
          {logged && (
            <div className="mt-[24px] flex justify-center">
              <Button onClick={() => push('/launches')}>
                {t('back_to_app', 'Back to the app')}
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Loading state
  return (
    <div className="flex flex-1 items-center justify-center text-white relative overflow-hidden">
      {/* Background gradient decoration */}
      <div className="absolute inset-0 opacity-30">
        <div className="absolute top-[20%] left-[10%] w-[300px] h-[300px] bg-[#38bdf8] rounded-full blur-[120px]" />
        <div className="absolute bottom-[20%] right-[10%] w-[250px] h-[250px] bg-[#a78bfa] rounded-full blur-[120px]" />
      </div>

      <div className="relative z-10 text-center">
        <div className="text-[28px] font-semibold mb-[12px]">
          {t('adding_channel', 'Adding Channel')}
        </div>
        <div className="text-[16px] text-gray-400">
          {t('please_wait', 'Please wait while we connect your account...')}
        </div>
        {/* Loading spinner */}
        <div className="mt-[32px] flex justify-center">
          <div className="w-[48px] h-[48px] border-[3px] border-[#38bdf8] border-t-transparent rounded-full animate-spin" />
        </div>
      </div>
    </div>
  );
};
