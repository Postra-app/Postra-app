'use client';

import React, { FC, useCallback, useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { useVariables } from '@gitroom/react/helpers/variable.context';
// /pure: the plain entry point injects js.stripe.com as a side effect of the
// import, and this component sits in the app layout, so every page loaded
// Stripe.js (250 KiB) and its m.stripe.com cookie. Now it loads on checkout.
import { loadStripe } from '@stripe/stripe-js/pure';
import type { Stripe } from '@stripe/stripe-js';
import { OrganizationSelector } from '@gitroom/frontend/components/layout/organization.selector';
import { LanguageComponent } from '@gitroom/frontend/components/layout/language.component';
import { AttachToFeedbackIcon } from '@gitroom/frontend/components/new-layout/sentry.feedback.component';
import NotificationComponent from '@gitroom/frontend/components/notifications/notification.component';
import dynamic from 'next/dynamic';
import { LogoTextComponent } from '@gitroom/frontend/components/ui/logo-text.component';
import {
  pricing,
  planLabel,
} from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { capitalize } from 'lodash';
import clsx from 'clsx';
import { LoadingComponent } from '@gitroom/frontend/components/layout/loading';
import { CheckIconComponent } from '@gitroom/frontend/components/ui/check.icon.component';
import {
  FAQComponent,
  FAQSection,
} from '@gitroom/frontend/components/billing/faq.component';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import {
  readChosenPlan,
  rememberChosenPlan,
} from '@gitroom/frontend/components/billing/chosen.plan';
import { useDubClickId } from '@gitroom/frontend/components/layout/dubAnalytics';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import useCookie from 'react-use-cookie';
import { LogoutComponent } from '@gitroom/frontend/components/layout/logout.component';
import { InvoicesComponent } from '@gitroom/frontend/components/layout/invoices.component';
import DeleteAccountComponent from '@gitroom/frontend/components/settings/delete-account.component';
import {
  StartTrialButton,
  TrialEndedHeadline,
  TrialLimitsBox,
  TrialPriceLine,
} from '@gitroom/frontend/components/billing/first.billing.trial';
import {
  BuyerSwitch,
  VatNote,
} from '@gitroom/frontend/components/billing/business.buyer';
import { usePlanPrice } from '@gitroom/frontend/components/billing/plan.price';
import type { Buyer } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/plan.prices';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { WelcomeVideo } from '@gitroom/frontend/components/billing/welcome.video';
import {
  planFeatures,
  PlanFeature,
} from '@gitroom/frontend/components/billing/plan.features';

const ModeComponent = dynamic(
  () => import('@gitroom/frontend/components/layout/mode.component'),
  {
    ssr: false,
  }
);

const EmbeddedBilling = dynamic(
  () =>
    import('@gitroom/frontend/components/billing/embedded.billing').then(
      (mod) => mod.EmbeddedBilling
    ),
  {
    ssr: false,
  }
);

export const FirstBillingComponent = () => {
  const { stripeClient } = useVariables();
  const user = useUser();
  const dub = useDubClickId();
  const [stripe, setStripe] = useState<null | Promise<Stripe>>(null);
  const [stripeFailed, setStripeFailed] = useState(false);
  const [tier, setTierState] = useState('STANDARD');
  const [period, setPeriod] = useState('MONTHLY');
  // The plan picked on the landing page, or earlier on this screen: the
  // screen reloads when the theme changes, and the choice went back to
  // Starter.
  useEffect(() => {
    const chosen = readChosenPlan();
    if (chosen) {
      setTierState(chosen);
    }
  }, []);
  const setTier = useCallback((plan: string) => {
    setTierState(plan);
    rememberChosenPlan(plan);
  }, []);
  const fetch = useFetch();
  const modals = useModals();
  const t = useT();
  const [datafast_visitor_id] = useCookie('datafast_visitor_id', '');
  const [datafast_session_id] = useCookie('datafast_session_id', '');
  const toaster = useToaster();
  // The trial starts without a card: the card form is loaded only for a
  // customer with no trial on offer, or one who chooses to pay now.
  const trialOffered = !!user?.allowTrial;
  const [payNow, setPayNow] = useState(false);
  const showCheckout = !trialOffered || payNow;
  const [starting, setStarting] = useState(false);
  const money = usePlanPrice();
  // Only a market with a price of its own for businesses asks.
  const [buyer, setBuyer] = useState<Buyer>('consumer');

  useEffect(() => {
    // An ad blocker or privacy extension stops Stripe.js from loading; that
    // was an unhandled rejection and a payment form that never appeared
    // (upstream cdaf61d6).
    const stripePromise = loadStripe(stripeClient);
    stripePromise.catch(() => setStripeFailed(true));
    setStripe(stripePromise);
  }, []);

  const planBody = useCallback(
    () =>
      JSON.stringify({
        billing: tier,
        period: period,
        ...(money.net ? { buyer } : {}),
        ...(datafast_visitor_id && datafast_session_id
          ? { datafast_visitor_id, datafast_session_id }
          : {}),
        ...(dub ? { dub } : {}),
      }),
    [tier, period, buyer, money, datafast_visitor_id, datafast_session_id, dub]
  );

  const loadCheckout = useCallback(async () => {
    return (
      await fetch('/billing/embedded', {
        method: 'POST',
        body: planBody(),
      })
    ).json();
  }, [planBody]);

  // One click, no card: the page then waits for the plan the way it does
  // after a checkout (/launches?check=<id>).
  const startTrial = useCallback(async () => {
    setStarting(true);
    try {
      const response = await fetch('/billing/start-trial', {
        method: 'POST',
        body: planBody(),
      });
      const body = await response.json().catch(() => ({}));
      if (response.ok && body?.id) {
        window.location.href = `/launches?onboarding=true&check=${encodeURIComponent(
          body.id
        )}`;
        return;
      }
      toaster.show(
        body?.message ||
          t(
            'billing_trial_start_failed',
            'The trial could not be started. Reload the page, or email hello@postra.co.uk if it keeps happening.'
          ),
        'warning'
      );
      setStarting(false);
    } catch {
      setStarting(false);
    }
  }, [planBody]);

  // GDPR: users without an active plan only ever see this page, so account
  // deletion must be reachable from here too — not just from app settings.
  const openDeleteAccount = useCallback(() => {
    modals.openModal({
      title: t('delete_account', 'Delete account'),
      children: <DeleteAccountComponent />,
    });
  }, [modals, t]);

  const { data, isLoading, error } = useSWR(
    showCheckout ? `/billing-${tier}-${period}-${buyer}` : null,
    loadCheckout,
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      revalidateIfStale: false,
      refreshWhenOffline: false,
      refreshWhenHidden: false,
    }
  );

  // A trial without a card that ran to its end: the screen says so.
  const trialEnded = !trialOffered && data?.trialEnded === true;

  // Without a client secret there is no checkout to show: Stripe threw on the
  // error body (409 for an organisation already subscribed, seen in Sentry)
  // and a
  // 5xx left the spinner turning for good.
  const checkoutError = error
    ? 'failed'
    : data && !data.client_secret
    ? data.statusCode === 409
      ? 'subscribed'
      : 'failed'
    : null;

  const price = useMemo(
    () =>
      Object.entries(pricing).filter(
        ([key, value]) => key !== 'FREE' && key !== 'TEAM'
      ),
    []
  );

  const JoinOver = () => {
    if (trialEnded) {
      return <TrialEndedHeadline />;
    }
    return (
      <>
        <div className="text-[46px] font-semibold leading-[110%] tablet:text-[36px] mobile:text-[30px]! whitespace-pre-line text-balance">
          {t('billing_headline_start', 'Create a month of content')}{' '}
          <span className="text-[#a78bfa]">
            {t('billing_headline_end', 'in one afternoon')}
          </span>
        </div>

        <WelcomeVideo />

        {trialOffered && (
          <div className="flex mt-[32px] mb-[10px] gap-[15px] tablet:mt-[32px] tablet:mb-[32px] text-[16px] font-medium mobile:flex-col">
            <div className="flex gap-[8px]">
              <div>
                <CheckIconComponent />
              </div>
              <div>{t('billing_no_risk_trial', '100% No-Risk Free Trial')}</div>
            </div>
            <div className="flex-1 flex gap-[8px] justify-center mobile:justify-start">
              <div>
                <CheckIconComponent />
              </div>
              <div>
                {t('billing_no_card_needed', 'No card needed to start')}
              </div>
            </div>
            <div className="flex gap-[8px]">
              <div>
                <CheckIconComponent />
              </div>
              <div>
                {t(
                  'billing_nothing_charged_after_trial',
                  'No card, so no charge when the trial ends'
                )}
              </div>
            </div>
          </div>
        )}
        {trialOffered && <TrialLimitsBox />}
      </>
    );
  };

  return (
    <div className="blurMe flex flex-1 flex-col pb-[60px] mobile:pb-[100px]">
      <div className="h-[92px] px-[80px] tablet:px-[32px] mobile:px-[16px]! py-[20px] flex border-b border-newColColor">
        <div className="flex-1 flex items-center text-textColor">
          <LogoTextComponent compact />
        </div>
        <div className="flex items-center">
          {/* On a phone each icon is a 44px target: its own box stays
              the size of the drawing, and an invisible layer around it takes
              the touch. */}
          <div className="flex gap-[20px] text-textItemBlur phone:gap-[18px] phone:[&_button]:relative phone:[&_button]:after:absolute phone:[&_button]:after:-inset-[13px] phone:[&_button]:after:content-['']">
            <OrganizationSelector />
            <InvoicesComponent />
            <div className="hover:text-newTextColor">
              <ModeComponent />
            </div>
            <div className="w-px h-[20px] bg-blockSeparator" />
            <LanguageComponent />
            <div className="w-px h-[20px] bg-blockSeparator" />
            <AttachToFeedbackIcon />
            {/* Developer SDK/CLI/MCP surface hidden until @postra/node ships */}
            {/*<NotificationComponent />*/}
            <div className="hover:text-newTextColor">
              {user?.tier.current === 'FREE' && (
                <LogoutComponent isIcon={true} />
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="flex px-[80px] tablet:px-[32px] mobile:px-[16px]! flex-1 flex-row tablet:flex-none tablet:flex-col-reverse">
        <div className="flex-1 py-[40px] tablet:pt-[80px] flex flex-col pe-[40px] tablet:pe-0">
          <div className="block tablet:hidden">
            <JoinOver />
          </div>
          {showCheckout && money.net && (
            <BuyerSwitch buyer={buyer} onChange={setBuyer} />
          )}
          {!showCheckout ? (
            <div className="mt-[24px] p-[24px] rounded-[20px] border-[1.5px] border-newColColor text-[16px]">
              {/* The plans are beside this box on a wide screen and above it
                  from the tablet layout down. */}
              <div className="font-semibold tablet:hidden">
                {t(
                  'billing_trial_no_card_here',
                  'Pick a plan on the right and start your free trial. No card is needed, so nothing is charged when the trial ends.'
                )}
              </div>
              <div
                className="font-semibold hidden tablet:block"
                data-testid="trial-pick-plan-above"
              >
                {t(
                  'billing_trial_no_card_here_above',
                  'Pick a plan above and start your free trial. No card is needed, so nothing is charged when the trial ends.'
                )}
              </div>
              <button
                type="button"
                className="mt-[12px] underline underline-offset-4 text-[14px] hover:text-newTextColor"
                onClick={() => setPayNow(true)}
              >
                {t(
                  'billing_pay_now_instead',
                  "Pay now instead and get your plan's full limits straight away"
                )}
              </button>
            </div>
          ) : stripeFailed ? (
            <div className="mt-[24px] p-[24px] rounded-[20px] border-[1.5px] border-newColColor text-[16px] font-medium">
              {t(
                'billing_stripe_load_failed',
                'The payment form could not be loaded. Please disable ad blockers or privacy extensions for this page and reload.'
              )}
            </div>
          ) : checkoutError ? (
            <div className="mt-[24px] p-[24px] rounded-[20px] border-[1.5px] border-newColColor text-[16px] font-medium">
              {checkoutError === 'subscribed'
                ? t(
                    'billing_already_subscribed',
                    'Your subscription is already set up. Reload the page in a few seconds to see your plan.'
                  )
                : t(
                    'billing_checkout_failed',
                    'The payment form could not be loaded. Reload the page, or email hello@postra.co.uk if it keeps happening.'
                  )}
            </div>
          ) : !isLoading && data && stripe ? (
            <EmbeddedBilling
              stripe={stripe}
              secret={data.client_secret}
              business={buyer === 'business'}
              showCoupon={period === 'MONTHLY'}
              autoApplyCoupon={data.auto_apply_coupon}
            />
          ) : (
            <LoadingComponent />
          )}
          <div className="mt-[16px] flex flex-col gap-[6px] text-[12px] text-newTextColor/50">
            <div>
              {t(
                'billing_stripe_link_note',
                'Payments are processed by Stripe. Cards saved with Stripe Link are stored in your Link account (link.com), not in Postra - manage or remove them there.'
              )}
            </div>
            <div>
              {t('billing_leaving_instead', 'Leaving instead?')}{' '}
              <span
                className="underline cursor-pointer hover:text-newTextColor"
                onClick={openDeleteAccount}
              >
                {t('billing_delete_your_account', 'Delete your account')}
              </span>
            </div>
          </div>
        </div>
        <div className="flex flex-col ps-[40px] tablet:ps-0! border-l border-newColColor py-[40px] mobile:pt-[24px]! tablet:border-none tablet:pb-0">
          <div className="top-[20px] sticky">
            <div className="hidden tablet:block">
              <JoinOver />
            </div>
            <div className="flex mb-[24px] mobile:flex-col">
              <div className="flex-1 text-[24px] font-bold">
                {t('billing_choose_plan', 'Choose a Plan')}
              </div>
              <div className="h-[44px] px-[6px] mobile:px-0 flex items-center justify-center mobile:justify-start gap-[12px] border border-newColColor rounded-[16px] select-none">
                {/* Buttons, not divs: from the keyboard only Starter, monthly
                    could be bought. */}
                <button
                  type="button"
                  aria-pressed={period === 'MONTHLY'}
                  className={clsx(
                    'h-[32px] mobile:flex-1 rounded-[6px] text-[16px] px-[12px] flex justify-center items-center focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-[#618DFF]',
                    period === 'MONTHLY'
                      ? 'bg-boxFocused text-textItemFocused'
                      : 'cursor-pointer'
                  )}
                  onClick={() => setPeriod('MONTHLY')}
                >
                  {t('billing_monthly', 'Monthly')}
                </button>
                <button
                  type="button"
                  aria-pressed={period === 'YEARLY'}
                  className={clsx(
                    'gap-[10px] h-[32px] mobile:flex-1 rounded-[6px] text-[16px] px-[12px] flex justify-center items-center focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-[#618DFF]',
                    period === 'YEARLY'
                      ? 'bg-boxFocused text-textItemFocused'
                      : 'cursor-pointer'
                  )}
                  onClick={() => setPeriod('YEARLY')}
                >
                  <span>{t('billing_yearly', 'Yearly')}</span>
                  <span className="bg-[#a78bfa] text-[white] px-[8px] rounded-[4px] mobile:hidden">
                    {t('billing_two_months_free', '2 months free')}
                  </span>
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-[8px] mobile:grid-cols-2! tablet:grid-cols-4 phone:grid-cols-1!">
              {price.map(
                ([key]) => (
                  <button
                    type="button"
                    aria-pressed={key === tier}
                    onClick={() => setTier(key)}
                    key={key}
                    className={clsx(
                      'text-start cursor-pointer select-none w-[266px] h-[138px] tablet:w-full tablet:h-[124px] p-[24px] tablet:p-[15px] rounded-[20px] flex flex-col phone:flex-row phone:items-center phone:justify-between phone:h-[64px]! phone:px-[20px] focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-[#618DFF]',
                      key === tier
                        ? 'border-[1.5px] border-[#618DFF]'
                        : 'border-[1.5px] border-newColColor'
                    )}
                  >
                    <div className="text-[20px] mobile:text-[18px] font-medium">
                      {planLabel(key)}
                    </div>
                    <div className="text-[24px] mobile:text-[18px] font-normal">
                      <span className="text-[44px] mobile:text-[30px] font-semibold">
                        {money.plan(
                          key,
                          period === 'YEARLY' ? 'YEARLY' : 'MONTHLY'
                        )}
                      </span>{' '}
                      {period === 'MONTHLY'
                        ? t('billing_per_month', '/ month')
                        : t('billing_per_year', '/ year')}
                    </div>
                  </button>
                ),
                []
              )}
            </div>
            {money.net && (
              <VatNote
                tier={tier}
                period={period === 'YEARLY' ? 'YEARLY' : 'MONTHLY'}
              />
            )}
            {trialOffered && (
              <TrialPriceLine
                price={money.plan(
                  tier,
                  period === 'YEARLY' ? 'YEARLY' : 'MONTHLY'
                )}
                period={period === 'YEARLY' ? 'YEARLY' : 'MONTHLY'}
                plan={planLabel(tier)}
              />
            )}
            {trialOffered && (
              <StartTrialButton onStart={startTrial} loading={starting} />
            )}
            <div className="flex flex-col mt-[54px] gap-[24px] tablet:mt-[40px]">
              <div className="text-[24px] font-bold">
                {t('billing_features', 'Features')}
              </div>
              <BillingFeatures tier={tier} />
            </div>
            <div className="flex flex-col mobile:hidden tablet:hidden">
              {/*<div>asd</div>*/}
              <FAQComponent />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export const BillingFeatures: FC<{ tier: string }> = ({ tier }) => {
  const t = useT();
  const features = useMemo(() => planFeatures(tier), [tier]);
  const renderFeature = (feature: PlanFeature) =>
    t(feature.key, feature.text, feature.vars);

  return (
    <div className="grid grid-cols-2 mobile:grid-cols-1 gap-y-[8px] gap-x-[32px]">
      {features.map((feature) => (
        <div
          key={feature.key}
          className={clsx(
            'flex items-center gap-[8px]',
            feature.key === 'billing_plan_platforms' &&
              'col-span-2 mobile:col-span-1'
          )}
        >
          <div>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="17"
              height="17"
              viewBox="0 0 17 17"
              fill="none"
            >
              <path
                d="M11.825 0H4.84167C1.80833 0 0 1.80833 0 4.84167V11.8167C0 14.8583 1.80833 16.6667 4.84167 16.6667H11.8167C14.85 16.6667 16.6583 14.8583 16.6583 11.825V4.84167C16.6667 1.80833 14.8583 0 11.825 0ZM12.3167 6.41667L7.59167 11.1417C7.475 11.2583 7.31667 11.325 7.15 11.325C6.98333 11.325 6.825 11.2583 6.70833 11.1417L4.35 8.78333C4.10833 8.54167 4.10833 8.14167 4.35 7.9C4.59167 7.65833 4.99167 7.65833 5.23333 7.9L7.15 9.81667L11.4333 5.53333C11.675 5.29167 12.075 5.29167 12.3167 5.53333C12.5583 5.775 12.5583 6.16667 12.3167 6.41667Z"
                fill="currentColor"
              />
            </svg>
          </div>
          <div>{renderFeature(feature)}</div>
        </div>
      ))}
    </div>
  );
};
