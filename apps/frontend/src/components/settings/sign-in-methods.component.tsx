'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { readResponseError } from '@gitroom/helpers/utils/response.error';
import { Card } from '@gitroom/frontend/components/ui/card';
import { Button } from '@gitroom/frontend/components/ui/button';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

type Identity = {
  id: string;
  provider: 'GOOGLE' | 'APPLE' | string;
  email: string;
};

type SignInMethods = {
  email: string;
  password: boolean;
  identities: Identity[];
  connectable: string[];
};

const providerName = (provider: string) =>
  provider === 'GOOGLE' ? 'Google' : provider === 'APPLE' ? 'Apple' : provider;

// Google sends the browser back to the callback page, which hands the code
// to Settings with these parameters (the state starts with `auth-link-`).
const CONNECT_PARAMS = ['connect', 'code', 'state'];

/**
 * Settings → Sign-in methods: the password and every Google or Apple way in
 * to the account. Google can be connected here (through Google's own sign-in
 * page); Apple is connected by signing in with Apple in the mobile app. Any of
 * them can be removed except the last one, and an account without a password
 * gets a link by mail to set one.
 */
const SignInMethodsComponent = () => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const [busy, setBusy] = useState('');
  const finishing = useRef(false);

  const load = useCallback(async () => {
    const response = await fetch('/user/sign-in-methods');
    // Refused while an admin looks at the account: nothing to show.
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as SignInMethods;
  }, []);
  const { data, isLoading, mutate } = useSWR('sign-in-methods', load, {
    revalidateOnFocus: false,
  });

  // Back from Google: finish connecting, then take the code out of the
  // address so a reload does not send it again.
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const provider = query.get('connect');
    const code = query.get('code');
    const state = query.get('state');
    if (!provider || finishing.current) {
      return;
    }
    finishing.current = true;
    const clean = new URL(window.location.href);
    CONNECT_PARAMS.forEach((p) => clean.searchParams.delete(p));
    window.history.replaceState(null, '', clean.pathname + clean.search);
    if (!code || !state) {
      toaster.show(
        t('sign_in_method_connect_cancelled', 'Connecting was cancelled.'),
        'warning'
      );
      return;
    }
    (async () => {
      setBusy(provider);
      const response = await fetch(
        `/user/sign-in-methods/${encodeURIComponent(provider)}`,
        { method: 'POST', body: JSON.stringify({ code, state }) }
      ).catch((): null => null);
      setBusy('');
      if (!response?.ok) {
        toaster.show(
          response
            ? await readResponseError(response)
            : t('sign_in_method_connect_failed', 'Connecting failed. Please try again.'),
          'warning'
        );
        return;
      }
      toaster.show(
        t('sign_in_method_connected', '{{provider}} is connected. You can now sign in with it.', {
          provider: providerName(provider.toUpperCase()),
        }),
        'success'
      );
      mutate();
    })();
  }, []);

  const connect = useCallback(async (provider: string) => {
    setBusy(provider);
    const response = await fetch(
      `/user/sign-in-methods/${encodeURIComponent(provider)}/link`
    ).catch((): null => null);
    if (!response?.ok) {
      setBusy('');
      toaster.show(
        response
          ? await readResponseError(response)
          : t('sign_in_method_connect_failed', 'Connecting failed. Please try again.'),
        'warning'
      );
      return;
    }
    const { link } = await response.json();
    window.location.href = link;
  }, []);

  const remove = useCallback(async (identity: Identity) => {
    setBusy(identity.id);
    const response = await fetch(
      `/user/sign-in-methods/${encodeURIComponent(identity.id)}`,
      { method: 'DELETE' }
    ).catch((): null => null);
    setBusy('');
    if (!response?.ok) {
      toaster.show(
        response
          ? await readResponseError(response)
          : t('sign_in_method_remove_failed', 'Removing failed. Please try again.'),
        'warning'
      );
      return;
    }
    toaster.show(
      t('sign_in_method_removed', '{{provider}} was removed.', {
        provider: providerName(identity.provider),
      }),
      'success'
    );
    mutate();
  }, []);

  const setPassword = useCallback(async () => {
    setBusy('password');
    const response = await fetch('/user/sign-in-methods/password', {
      method: 'POST',
    }).catch((): null => null);
    setBusy('');
    if (!response?.ok) {
      toaster.show(
        response
          ? await readResponseError(response)
          : t('sign_in_method_mail_failed', 'We could not send the email. Please try again later.'),
        'warning'
      );
      return;
    }
    toaster.show(
      t('sign_in_method_password_mail_sent', 'We sent a link to set a password to {{email}}.', {
        email: data?.email || '',
      }),
      'success'
    );
  }, [data?.email]);

  if (isLoading) {
    return (
      <Card className="my-[16px] p-[24px]">
        <div className="animate-pulse">{t('loading', 'Loading')}</div>
      </Card>
    );
  }
  if (!data) {
    return null;
  }

  const ways = (data.password ? 1 : 0) + data.identities.length;
  const missing = data.connectable.filter(
    (p) => !data.identities.some((i) => i.provider === p)
  );

  return (
    <Card
      className="my-[16px] p-[24px] flex flex-col gap-[16px]"
      data-testid="sign-in-methods"
    >
      <div className="flex flex-col gap-[4px]">
        <div className="text-[15px] font-semibold">
          {t('sign_in_methods', 'Sign-in methods')}
        </div>
        <div className="text-[13px] text-newTextColor/70 max-w-[560px]">
          {t(
            'sign_in_methods_description',
            'The ways you can sign in to your account. Keep at least one.'
          )}
        </div>
      </div>

      <div
        className="flex items-center justify-between gap-[16px]"
        data-testid="sign-in-method-password"
      >
        <div className="flex flex-col">
          <div className="text-[14px]">{t('sign_in_method_password', 'Password')}</div>
          <div className="text-[12.5px] text-newTextColor/55">
            {data.password
              ? t('sign_in_method_password_set', 'Email {{email}} and your password', {
                  email: data.email,
                })
              : t('sign_in_method_password_none', 'No password yet')}
          </div>
        </div>
        {!data.password && (
          <Button
            secondary
            loading={busy === 'password'}
            onClick={setPassword}
          >
            {t('sign_in_method_set_password', 'Set a password')}
          </Button>
        )}
      </div>

      {data.identities.map((identity) => (
        <div
          key={identity.id}
          className="flex items-center justify-between gap-[16px]"
          data-testid={`sign-in-method-${identity.provider.toLowerCase()}`}
        >
          <div className="flex flex-col">
            <div className="text-[14px]">{providerName(identity.provider)}</div>
            <div className="text-[12.5px] text-newTextColor/55">
              {identity.email}
            </div>
          </div>
          <Button
            secondary
            disabled={ways <= 1}
            title={
              ways <= 1
                ? t(
                    'sign_in_method_last',
                    'This is the only way to sign in to your account. Set a password or connect another account first.'
                  )
                : undefined
            }
            loading={busy === identity.id}
            onClick={() => remove(identity)}
          >
            {t('sign_in_method_remove', 'Remove')}
          </Button>
        </div>
      ))}

      {missing.map((provider) => (
        <div
          key={provider}
          className="flex items-center justify-between gap-[16px]"
          data-testid={`sign-in-method-connect-${provider.toLowerCase()}`}
        >
          <div className="flex flex-col">
            <div className="text-[14px]">{providerName(provider)}</div>
            <div className="text-[12.5px] text-newTextColor/55">
              {t('sign_in_method_not_connected', 'Not connected')}
            </div>
          </div>
          <Button
            secondary
            loading={busy === provider}
            onClick={() => connect(provider)}
          >
            {t('sign_in_method_connect', 'Connect')}
          </Button>
        </div>
      ))}
    </Card>
  );
};

export default SignInMethodsComponent;
