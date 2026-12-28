'use client';

import { marketOf } from '@gitroom/helpers/market/market';
import { readChosenPlan } from '@gitroom/frontend/components/billing/chosen.plan';
import {
  FormProvider,
  Resolver,
  SubmitHandler,
  useForm,
} from 'react-hook-form';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { isFetchHandledError } from '@gitroom/helpers/utils/fetch.errors';
import Link from 'next/link';
import { Button } from '@gitroom/frontend/components/ui/button';
import { Input } from '@gitroom/react/form/input';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { classValidatorResolver } from '@hookform/resolvers/class-validator';
import { CreateOrgUserDto } from '@gitroom/nestjs-libraries/dtos/auth/create.org.user.dto';
import { GithubProvider } from '@gitroom/frontend/components/auth/providers/github.provider';
import { TRIAL_DAYS } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { useRouter, useSearchParams } from 'next/navigation';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import clsx from 'clsx';
import { GoogleProvider } from '@gitroom/frontend/components/auth/providers/google.provider';
import { OauthProvider } from '@gitroom/frontend/components/auth/providers/oauth.provider';
import { useFireEvents } from '@gitroom/helpers/utils/use.fire.events';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import useCookie from 'react-use-cookie';
import {
  cleanSignupSource,
  SignupSource,
  signupSourceFromParams,
} from '@gitroom/helpers/utils/signup.source';
import { useSignupOffer } from '@gitroom/frontend/components/auth/signup.offer';
import {
  offerEnded,
  offerHeading,
  offerNote,
} from '@gitroom/frontend/components/auth/signup.offer.text';
type Inputs = {
  email: string;
  password: string;
  company?: string;
  providerToken: string;
  provider: string;
  termsAccepted: boolean;
};

// Lightweight, dependency-free strength heuristic (length + character classes).
// This is a UX hint only — the real password policy (min 8 characters)
// is enforced server-side on /auth/register.
function passwordScore(password: string): number {
  if (!password) return 0;
  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++;
  if (/\d/.test(password)) score++;
  if (/[^A-Za-z0-9]/.test(password)) score++;
  return Math.min(score, 4);
}
export function Register() {
  const getQuery = useSearchParams();
  const fetch = useFetch();
  const { disableRegistration } = useVariables();
  const [provider] = useState(getQuery?.get('provider')?.toUpperCase());
  const [code, setCode] = useState(getQuery?.get('code') || '');
  const [state] = useState(getQuery?.get('state') || '');
  const [show, setShow] = useState(false);
  // While sign-ups are closed: the invitation link (?invite) shows the form,
  // and a new Google account gets it when the backend says its address may
  // sign up (a plan was promised to it). Everyone else sees "closed".
  const [invited] = useState(!!getQuery?.has('invite'));
  const [allowed, setAllowed] = useState(false);
  const [failed, setFailed] = useState('');
  // The campaign a new account came from, on the way back from a sign-in
  // provider: the backend kept it with the sign-in state and returns it here.
  // Held in memory only.
  const [signup, setSignup] = useState<SignupSource>({});
  // The address the provider signed the visitor in with, shown on the form.
  const [providerEmail, setProviderEmail] = useState('');
  const t = useT();
  useEffect(() => {
    if (provider && code) {
      load();
    }
  }, []);
  const load = useCallback(async () => {
    const response = await fetch(
      `/auth/oauth/${provider?.toUpperCase() || 'LOCAL'}/exists`,
      {
        method: 'POST',
        body: JSON.stringify({
          code,
          state,
        }),
      }
    ).catch((): null => null);
    // A spent state or a refused code answers 400 in plain text; reading it
    // as JSON threw and left the spinner up for good.
    if (!response?.ok) {
      setFailed(
        (await response?.text().catch(() => '')) ||
          t(
            'provider_sign_in_failed',
            'Sign-in with this provider failed. Please try again.'
          )
      );
      return;
    }
    const {
      token,
      login,
      canRegister,
      signup: cameFrom,
      email,
      passwordAccount,
    } = await response.json();
    // The address has an account made with a password: signing up again
    // would only end in "This email is already taken".
    if (passwordAccount) {
      setFailed(
        t(
          'provider_password_account',
          'This email already has a Postra account with a password. Sign in with your password, then connect Google in Settings.'
        )
      );
      return;
    }
    // Existing account — the backend already set the auth cookie.
    if (login) {
      window.location.href = '/';
      return;
    }
    if (token) {
      setAllowed(!!canRegister);
      setSignup(cleanSignupSource(cameFrom));
      setProviderEmail(typeof email === 'string' ? email : '');
      setCode(token);
      setShow(true);
    }
  }, [provider, code, state, t]);
  // Defence in depth: proxy.ts already 302s /auth/register to /auth/login while
  // DISABLE_REGISTRATION is on, and the backend refuses the POST. This covers the
  // page being reached without the middleware (and makes the closure legible).
  // Coming back from Google, an existing account is signed in by load() above
  // first; only a new one is told sign-ups are closed.
  if (failed) {
    return (
      <div
        className="flex flex-1 flex-col"
        data-testid="provider-sign-in-failed"
      >
        <p className="text-[15px] text-textColor/78">{failed}</p>
        <p className="mt-[24px] text-sm text-textColor/66">
          <Link
            href="/auth/login"
            className="underline underline-offset-4 cursor-pointer text-textColor hover:text-[#38bdf8]"
          >
            {t('sign_in', 'Sign In')}
          </Link>
        </p>
      </div>
    );
  }
  if (disableRegistration && !(provider && code ? show && allowed : invited)) {
    return provider && code && !show ? (
      <LoadingComponent />
    ) : (
      <RegistrationClosed />
    );
  }
  if (!code && !provider) {
    return <RegisterAfter token="" provider="LOCAL" />;
  }
  if (!show) {
    return <LoadingComponent />;
  }
  return (
    <RegisterAfter
      token={code}
      provider={provider?.toUpperCase() || 'LOCAL'}
      signup={signup}
      email={providerEmail}
    />
  );
}
function RegistrationClosed() {
  const t = useT();
  return (
    <div className="flex flex-1 flex-col">
      <h1 className="cursor-pointer text-start text-[40px] font-bold tracking-[-0.04em] text-white">
        {t('registration_closed_title', 'Sign-ups are closed')}
      </h1>
      <p className="mt-[8px] text-[15px] text-textColor/58">
        {t(
          'registration_closed_body',
          'Postra is not accepting new accounts right now. If you already have an account you can still sign in.'
        )}
      </p>
      <p className="mt-[24px] text-sm text-textColor/66">
        <Link
          href="/auth/login"
          className="underline underline-offset-4 cursor-pointer text-textColor hover:text-[#38bdf8]"
        >
          {t('sign_in', 'Sign In')}
        </Link>
      </p>
    </div>
  );
}
function getHelpfulReasonForRegistrationFailure(httpCode: number) {
  switch (httpCode) {
    case 400:
      return 'This email is already taken';
    case 404:
      return 'Your browser got a 404 when trying to contact the API, the most likely reasons for this are the NEXT_PUBLIC_BACKEND_URL is set incorrectly, or the backend is not running.';
  }
  return 'Unhandled error: ' + httpCode;
}
export function RegisterAfter({
  token,
  provider,
  signup,
  email,
}: {
  token: string;
  provider: string;
  signup?: SignupSource;
  email?: string;
}) {
  const t = useT();
  const { isGeneral, genericOauth, billingEnabled, market } = useVariables();
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const fireEvents = useFireEvents();
  const [datafast_visitor_id] = useCookie('datafast_visitor_id');
  const searchParams = useSearchParams();
  // A new account is offered the free trial on its plan screen. An invitation
  // (?invite) comes with a plan already and a team invitation (?org) joins
  // someone else's, so neither is promised a trial.
  const offersTrial =
    !!billingEnabled &&
    !searchParams?.has('invite') &&
    !searchParams?.has('org');
  // Market signal from the landing CTA (postra.co.uk → ?region=uk). Persisted to a
  // cookie so it survives the OAuth round-trip, then sent at submit to tag the org.
  const [regionCookie, setRegionCookie] = useCookie('postra_region', '');
  useEffect(() => {
    const r = searchParams?.get('region')?.toUpperCase();
    if (r === 'PL' || r === 'UK') {
      setRegionCookie(r);
    }
  }, [searchParams]);
  // "Start Pro trial" on the landing page links here with ?plan=pro: kept in
  // the browser so the plan screen opens on that plan after activation.
  useEffect(() => {
    readChosenPlan();
  }, []);
  const isAfterProvider = useMemo(() => {
    return !!token && !!provider;
  }, [token, provider]);
  // An offer link (?offer=, or the code the backend kept through a sign-in
  // provider): the page says what it gives instead of promising the trial.
  const offerCode =
    signup?.signupOffer || signupSourceFromParams(searchParams).signupOffer;
  const offer = useSignupOffer(offerCode);
  const lang =
    typeof document === 'undefined' ? undefined : document.documentElement.lang;
  const providerLabel =
    provider === 'GOOGLE' ? 'Google' : provider === 'GITHUB' ? 'GitHub' : 'your provider';
  const resolver = useMemo(() => {
    // The DTO class validates the same fields; since @hookform/resolvers 5 the
    // resolver is typed by that class, which is wider than the form's own type.
    return classValidatorResolver(
      CreateOrgUserDto
    ) as unknown as Resolver<Inputs>;
  }, []);
  const form = useForm<Inputs>({
    resolver,
    defaultValues: {
      providerToken: token,
      provider: provider,
      // No default for termsAccepted: one would untick a box ticked early.
    },
  });
  const fetchData = useFetch();
  const passwordValue = form.watch('password') || '';
  const strength = useMemo(() => passwordScore(passwordValue), [passwordValue]);
  const strengthMeta = [
    { label: t('password_weak', 'Weak'), color: '#f87171' },
    { label: t('password_weak', 'Weak'), color: '#f87171' },
    { label: t('password_fair', 'Fair'), color: '#fbbf24' },
    { label: t('password_good', 'Good'), color: '#38bdf8' },
    { label: t('password_strong', 'Strong'), color: '#34d399' },
  ][strength];
  const onSubmit: SubmitHandler<Inputs> = async (data) => {
    setLoading(true);
    const region =
      searchParams?.get('region')?.toUpperCase() || regionCookie || '';
    const payload = data;
    // The campaign the visitor came from: read from this page's address when
    // the form is sent (or handed over after a sign-in provider), never
    // stored in the browser.
    const cameFrom = { ...signup, ...signupSourceFromParams(searchParams) };
    await fetchData('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        ...payload,
        datafast_visitor_id,
        ...(region === 'PL' || region === 'UK' ? { region } : {}),
        ...cameFrom,
      }),
    })
      .then(async (response) => {
        setLoading(false);
        if (response.status === 200) {
          fireEvents('register');
          if (response.headers.get('activate') === 'true') {
            router.push('/auth/activate');
          } else {
            router.push('/auth/login');
          }
        } else {
          const message = await response.text();
          // Route the server error to the field it's actually about, so a
          // password-policy failure (e.g. too short) doesn't highlight
          // the email field.
          form.setError(/password/i.test(message) ? 'password' : 'email', {
            message,
          });
        }
      })
      .catch((e) => {
        setLoading(false);
        // A status handled globally rejects instead of resolving (as in
        // login.tsx). The sign-up limit is per IP per day, so say so on the
        // form; a 5xx already produced its own toast.
        if (isFetchHandledError(e)) {
          if (e.status === 429) {
            form.setError('email', {
              message: t(
                'too_many_signups',
                'Too many sign-ups from this network today. Please try again tomorrow or email hello@postra.co.uk.'
              ),
            });
          }
          return;
        }
        console.error('[Postra:auth] register request failed', e);
        form.setError('email', {
          message: t(
            'connection_error_try_again',
            'Connection error - check your internet and try again.'
          ),
        });
      });
  };
  return (
    <FormProvider {...form}>
      <form method="post" className="flex-1 flex min-w-0" onSubmit={form.handleSubmit(onSubmit)}>
        {/* min-w-0 here and on the form: a flex item is never narrower than
            its content, and Safari counts a text field as 20 characters wide,
            so at 320px the form ran 13px past the screen. */}
        <div className="flex flex-col flex-1 min-w-0">
          <div>
            <h1 className="cursor-pointer text-start text-[40px] font-bold tracking-[-0.04em] text-white">
              {isAfterProvider
                ? t('sign_up_one_more_step', 'One more step')
                : offer
                ? offerHeading(t, offer)
                : offersTrial
                  ? t('sign_up_start_trial', 'Start your {{days}}-day Postra trial', {
                      days: TRIAL_DAYS,
                    })
                  : t('sign_up', 'Sign Up')}
            </h1>
            {isAfterProvider ? (
              // Back from the sign-in provider without a Postra account: say
              // that the sign-in worked and what is left, so a person who
              // meant to sign in understands why a form is here.
              <>
                <p
                  className="mt-[8px] text-[15px] text-textColor/78"
                  data-testid="after-provider-note"
                >
                  {email
                    ? t(
                        'sign_up_after_provider_as',
                        'You are signed in with {{provider}} as {{email}}.',
                        { provider: providerLabel, email }
                      )
                    : t(
                        'sign_up_after_provider',
                        'You are signed in with {{provider}}.',
                        { provider: providerLabel }
                      )}{' '}
                  {t(
                    'sign_up_after_provider_accept',
                    'You do not have a Postra account yet: accept the terms to create one. A company name is optional.'
                  )}
                </p>
                <p className="mt-[8px] mb-[20px] text-sm text-textColor/66">
                  {t(
                    'sign_up_have_password_account',
                    'Already have an account with a password?'
                  )}
                  &nbsp;
                  <Link
                    href="/auth/login"
                    className="underline underline-offset-4 cursor-pointer text-textColor hover:text-[#38bdf8]"
                  >
                    {t('sign_in', 'Sign In')}
                  </Link>
                </p>
                {offer && (
                  <p
                    data-testid="register-offer-note"
                    className="mb-[20px] text-[15px] font-semibold text-textColor"
                  >
                    {offerHeading(t, offer)}. {offerNote(t, offer, lang)}
                  </p>
                )}
              </>
            ) : (
              <>
                <p className="mt-[8px] text-[15px] text-textColor/58">
                  {t(
                    'auth_register_subtitle',
                    'Create your Postra workspace and plan content faster.'
                  )}
                </p>
                {offer ? (
                  <p
                    data-testid="register-offer-note"
                    className="mt-[6px] text-[15px] font-semibold text-textColor"
                  >
                    {offerNote(t, offer, lang)}
                  </p>
                ) : (
                  offersTrial && (
                    <p
                      data-testid="register-trial-note"
                      className="mt-[6px] text-[15px] font-semibold text-textColor"
                    >
                      {t('auth_register_trial_free', 'Free, no card needed.')}
                    </p>
                  )
                )}
                {!!offerCode && offer === null && (
                  <p
                    data-testid="register-offer-ended"
                    className="mt-[6px] text-[14px] text-textColor/78"
                  >
                    {offerEnded(t, TRIAL_DAYS)}
                  </p>
                )}
              </>
            )}
          </div>
          {!isAfterProvider && (
            <div className="mb-[12px] mt-[28px] text-[12px] font-semibold uppercase tracking-[0.08em] text-textColor/55">
              {t('continue_with', 'Continue With')}
            </div>
          )}
          <div className="flex flex-col">
            {!isAfterProvider &&
              (!isGeneral ? (
                <GithubProvider />
              ) : (
                <div className="gap-[8px] flex">
                  {genericOauth && isGeneral ? (
                    <OauthProvider />
                  ) : (
                    <GoogleProvider />
                  )}
                </div>
              ))}
            {!isAfterProvider && (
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
            )}
            <div className="flex flex-col gap-[12px]">
              <div className="text-textColor">
                {!isAfterProvider && (
                  <>
                    <Input
                      label="Email"
                      translationKey="label_email"
                      {...form.register('email', {
                        onChange: () => form.clearErrors('email'),
                      })}
                      type="email"
                      autoComplete="email"
                      placeholder={t('email_address', 'Email Address')}
                    />
                    <Input
                      label="Password"
                      translationKey="label_password"
                      {...form.register('password', {
                        onChange: () => form.clearErrors('password'),
                      })}
                      autoComplete="new-password"
                      type="password"
                      placeholder={t('label_password', 'Password')}
                    />
                    {passwordValue && (
                      <div className="mt-[-6px] mb-[14px] flex flex-col gap-[6px]">
                        <div className="flex gap-[4px]">
                          {[0, 1, 2, 3].map((i) => (
                            <div
                              key={i}
                              className="h-[4px] flex-1 rounded-full transition-colors"
                              style={{
                                backgroundColor:
                                  i < strength
                                    ? strengthMeta.color
                                    : 'rgba(255,255,255,0.1)',
                              }}
                            />
                          ))}
                        </div>
                        <span
                          className="text-[11px] font-semibold"
                          style={{ color: strengthMeta.color }}
                        >
                          {strengthMeta.label}
                        </span>
                      </div>
                    )}
                  </>
                )}
                {/* Optional: without it the workspace is named after the
                    part of the address before the @. */}
                <Input
                  label="Company (optional)"
                  translationKey="label_company_optional"
                  {...form.register('company')}
                  autoComplete="organization"
                  type="text"
                  placeholder={t('label_company_optional', 'Company (optional)')}
                />
              </div>
              <div
                className={clsx(
                  'rounded-[14px] border border-white/8 bg-white/2.5 px-[14px] py-[12px] text-[12px] text-textColor/68'
                )}
              >
                <div className="flex items-start gap-[10px]">
                  {/* The browser's own checkbox: it can be ticked before the
                      scripts have loaded, and the form then reads it. */}
                  <span className="relative shrink-0 w-[24px] h-[24px]">
                    <input
                      type="checkbox"
                      {...form.register('termsAccepted')}
                      aria-label={t(
                        'accept_terms_aria',
                        'I accept the Terms of Service and Privacy Policy, and confirm that I am 18 or older'
                      )}
                      className="peer absolute inset-0 m-0 w-[24px] h-[24px] appearance-none cursor-pointer rounded-[4px] border-2 border-customColor1 bg-customColor2 checked:border-forth checked:bg-forth outline-hidden focus-visible:ring-2 focus-visible:ring-[#38bdf8] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
                    />
                    <svg
                      aria-hidden
                      viewBox="0 0 24 24"
                      className="absolute inset-[2px] hidden pointer-events-none text-white peer-checked:block"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  </span>
                  <div>
                    {t('i_accept_the', 'I accept the')}
                    &nbsp;
                    <a
                      href={`${marketOf(market).site}/terms`}
                      className="underline underline-offset-4 hover:text-[#38bdf8]"
                      target="_blank"
                      rel="nofollow noopener noreferrer"
                    >
                      {t('terms_of_service', 'Terms of Service')}
                    </a>
                    &nbsp;
                    {t('and', 'and')}&nbsp;
                    <a
                      href={`${marketOf(market).site}/privacy`}
                      target="_blank"
                      rel="nofollow noopener noreferrer"
                      className="underline underline-offset-4 hover:text-[#38bdf8]"
                    >
                      {t('privacy_policy', 'Privacy Policy')}
                    </a>
                    ,&nbsp;
                    {t(
                      'and_confirm_18_or_older',
                      'and confirm that I am 18 or older'
                    )}
                  </div>
                </div>
                {!!form.formState.errors.termsAccepted && (
                  <div className="mt-[8px] text-[#f87171]">
                    {form.formState.errors.termsAccepted.message}
                  </div>
                )}
              </div>
              <div className="text-center mt-6">
                <div className="w-full flex">
                  <Button
                    type="submit"
                    className="flex-1 rounded-[12px] h-[52px]!"
                    loading={loading}
                  >
                    {t('create_account', 'Create Account')}
                  </Button>
                </div>
                <p className="mt-4 text-sm text-textColor/66">
                  {t('already_have_an_account', 'Already Have An Account?')}
                  &nbsp;
                  <Link
                    href="/auth/login"
                    className="underline underline-offset-4 cursor-pointer text-textColor hover:text-[#38bdf8]"
                  >
                    {t('sign_in', 'Sign In')}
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
