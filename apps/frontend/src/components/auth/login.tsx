'use client';

import {
  useForm,
  SubmitHandler,
  FormProvider,
  Resolver,
} from 'react-hook-form';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { isFetchHandledError } from '@gitroom/helpers/utils/fetch.errors';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Button } from '@gitroom/frontend/components/ui/button';
import { Input } from '@gitroom/react/form/input';
import { useMemo, useState } from 'react';
import { classValidatorResolver } from '@hookform/resolvers/class-validator';
import { LoginUserDto } from '@gitroom/nestjs-libraries/dtos/auth/login.user.dto';
import { GithubProvider } from '@gitroom/frontend/components/auth/providers/github.provider';
import { OauthProvider } from '@gitroom/frontend/components/auth/providers/oauth.provider';
import { GoogleProvider } from '@gitroom/frontend/components/auth/providers/google.provider';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
type Inputs = {
  email: string;
  password: string;
  providerToken: '';
  provider: 'LOCAL';
};
export function Login() {
  const t = useT();
  const [loading, setLoading] = useState(false);
  const [notActivated, setNotActivated] = useState(false);
  const { isGeneral, genericOauth, disableRegistration } = useVariables();
  // Sent here by an invitation to a team while sign-ups are closed (proxy.ts):
  // the sign-up link is back, and opens the form (`?invite`).
  const searchParams = useSearchParams();
  const invited = !!searchParams?.has('invited');
  // Arrived here straight after deleting the account: say it worked.
  const deleted = searchParams?.get('deleted') === '1';
  const resolver = useMemo(() => {
    // The DTO class validates the same fields; since @hookform/resolvers 5 the
    // resolver is typed by that class, which is wider than the form's own type.
    return classValidatorResolver(LoginUserDto) as unknown as Resolver<Inputs>;
  }, []);
  const form = useForm<Inputs>({
    resolver,
    defaultValues: {
      providerToken: '',
      provider: 'LOCAL',
    },
  });
  const fetchData = useFetch();
  const onSubmit: SubmitHandler<Inputs> = async (data) => {
    setLoading(true);
    setNotActivated(false);
    try {
      const login = await fetchData('/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          ...data,
          provider: 'LOCAL',
        }),
      });
      if (login.ok) {
        // success is handled globally (the `reload` response header);
        // keep the spinner while the redirect happens
        return;
      }
      if (login.status === 400) {
        const errorMessage = await login.text();
        if (errorMessage === 'User is not activated') {
          setNotActivated(true);
        } else {
          form.setError('email', {
            message: errorMessage,
          });
        }
      } else {
        console.error('[Postra:auth] login failed', login.status);
        form.setError('email', {
          message: t(
            'login_failed_try_again',
            'Something went wrong, please try again.'
          ),
        });
      }
      setLoading(false);
    } catch (e) {
      // A status handled globally never reaches the branches above — customFetch
      // rejects instead of resolving. The rate limit is worth restating on the
      // form itself (it is the login endpoint's own `@Throttle`, 5 per 15 min);
      // a 5xx already produced its own toast, and blaming the user's internet
      // for a backend restart would be a lie.
      if (isFetchHandledError(e)) {
        if (e.status === 429) {
          form.setError('email', {
            message: t(
              'too_many_login_attempts',
              'Too many attempts - please wait a few minutes and try again.'
            ),
          });
        }
        setLoading(false);
        return;
      }
      console.error('[Postra:auth] login request failed', e);
      form.setError('email', {
        message: t(
          'connection_error_try_again',
          'Connection error - check your internet and try again.'
        ),
      });
      setLoading(false);
    }
  };
  return (
    <FormProvider {...form}>
      {/* post: pressed before the scripts have loaded, the browser sends the
          form itself, and a form without a method puts the password in the
          address. The same on every form of these pages. */}
      <form method="post" className="flex-1 flex min-w-0" onSubmit={form.handleSubmit(onSubmit)}>
        {/* min-w-0 here and on the form: a flex item is never narrower than
            its content, and Safari counts a text field as 20 characters wide,
            so at 320px the form ran 13px past the screen. */}
        <div className="flex flex-col flex-1 min-w-0">
          <div>
            <h1 className="cursor-pointer text-start text-[40px] font-bold tracking-[-0.04em] text-white">
              {t('sign_in', 'Sign In')}
            </h1>
            <p className="mt-[8px] text-[15px] text-textColor/58">
              {t(
                'auth_login_subtitle',
                'Access your workspace, calendar and connected channels.'
              )}
            </p>
          </div>
          {deleted && (
            <div
              role="status"
              className="mt-[20px] rounded-[10px] border border-emerald-400/40 bg-emerald-400/10 px-[14px] py-[10px] text-[14px] text-textColor"
            >
              {t('account_deleted', 'Your account has been deleted')}
            </div>
          )}
          {/* Shown while sign-ups are closed too: an existing account that
              signs in with Google has no other way in. A new Google user is
              told sign-ups are closed on the next page. */}
          <div className="mb-[12px] mt-[28px] text-[12px] font-semibold uppercase tracking-[0.08em] text-textColor/55">
            {t('continue_with', 'Continue With')}
          </div>
          <div className="flex flex-col">
            <>
              {isGeneral && genericOauth ? (
                <OauthProvider />
              ) : !isGeneral ? (
                <GithubProvider />
              ) : (
                <div className="gap-[8px] flex">
                  <GoogleProvider />
                </div>
              )}
              <div className="h-[20px] mb-[24px] mt-[24px] relative">
                <div className="absolute top-[50%] h-px w-full translate-y-[-50%] bg-white/10" />
                <div
                  className={`absolute z-1 justify-center items-center w-full inset-s-0 top-[-4px] flex`}
                >
                  <div className="rounded-full border border-white/8 bg-[rgba(15,23,42,0.92)] px-[16px] py-[4px] text-[11px] font-bold uppercase tracking-[0.08em] text-textColor/52">
                    {t('or', 'OR')}
                  </div>
                </div>
              </div>
            </>
            <div className="flex flex-col gap-[12px]">
              <div className="text-textColor">
                <Input
                  label="Email"
                  translationKey="label_email"
                  {...form.register('email')}
                  type="email"
                  autoComplete="email"
                  placeholder={t('email_address', 'Email Address')}
                />
                <Input
                  label="Password"
                  translationKey="label_password"
                  {...form.register('password')}
                  autoComplete="current-password"
                  type="password"
                  placeholder={t('label_password', 'Password')}
                />
              </div>
              {notActivated && (
                <div className="mb-4 rounded-[16px] border border-amber-400/20 bg-amber-500/10 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
                  <p className="mb-2 text-sm text-amber-300">
                    {t(
                      'account_not_activated',
                      'Your account is not active yet. Check your email for the activation link.'
                    )}
                  </p>
                  <Link
                    href="/auth/activate"
                    className="text-sm text-amber-200 underline underline-offset-4 hover:text-amber-100"
                  >
                    {t('resend_activation_email', 'Resend Activation Email')}
                  </Link>
                </div>
              )}
              <div className="text-center mt-6">
                <div className="w-full flex">
                  <Button
                    type="submit"
                    className="flex-1 rounded-[12px] h-[52px]!"
                    loading={loading}
                  >
                    {t('sign_in_1', 'Sign in')}
                  </Button>
                </div>
                {(!disableRegistration || invited) && (
                  <p className="mt-4 text-sm text-textColor/66">
                    {t('don_t_have_an_account', "Don't Have An Account?")}&nbsp;
                    <Link
                      href={
                        disableRegistration
                          ? '/auth/register?invite'
                          : '/auth/register'
                      }
                      className="underline underline-offset-4 cursor-pointer text-textColor hover:text-[#38bdf8]"
                    >
                      {t('sign_up', 'Sign Up')}
                    </Link>
                  </p>
                )}
                <p className="mt-4 text-sm">
                  <Link
                    href="/auth/forgot"
                    className="cursor-pointer underline underline-offset-4 text-textColor/66 hover:text-[#38bdf8]"
                  >
                    {t('forgot_password', 'Forgot password')}
                  </Link>
                </p>
              </div>
            </div>
          </div>
        </div>
      </form>
    </FormProvider>
  );
}
