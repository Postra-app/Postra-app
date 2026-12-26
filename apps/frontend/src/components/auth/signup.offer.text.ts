import type { useT } from '@gitroom/react/translation/get.transation.service.client';

// What an offer link gives, as GET /auth/offer/:code describes it.
export type SignupOffer = {
  plan: string;
  months: number;
  expiresAt: string;
};

type Translate = ReturnType<typeof useT>;

// What the sign-up page says to someone who came through an offer link.
export const offerHeading = (t: Translate, offer: SignupOffer) =>
  offer.months === 1
    ? t('signup_offer_heading_one', '1 month of Postra {{plan}}, free', {
        plan: offer.plan,
      })
    : t('signup_offer_heading', '{{months}} months of Postra {{plan}}, free', {
        months: offer.months,
        plan: offer.plan,
      });

// The day in the visitor's language, e.g. "1 January 2027". The page's
// English is plain "en", which a browser reads as American ("January 1,
// 2027"); Postra writes dates day first, as Billing does.
export const offerLastDay = (expiresAt: string, lang?: string) =>
  new Date(expiresAt).toLocaleDateString(!lang || lang === 'en' ? 'en-GB' : lang, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

export const offerNote = (t: Translate, offer: SignupOffer, lang?: string) =>
  t('signup_offer_note', 'No card needed. This offer ends on {{date}}.', {
    date: offerLastDay(offer.expiresAt, lang),
  });

export const offerEnded = (t: Translate, days: number) =>
  t(
    'signup_offer_ended',
    'This offer has ended. You can still try Postra free for {{days}} days, no card needed.',
    { days }
  );
