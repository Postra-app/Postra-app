// The country a deployment of Postra sells in. One image serves every market:
// MARKET (uk by default) picks the settings below when the process starts.
// What differs between countries belongs here, not in the code that uses it.

export type MarketCode = 'uk' | 'pl';

// The languages Postra is offered in.
export const LANGUAGES = ['en', 'pl'] as const;
export type Language = (typeof LANGUAGES)[number];

export const isLanguage = (value: unknown): value is Language =>
  LANGUAGES.includes(value as Language);

export interface Market {
  code: MarketCode;
  currency: 'gbp' | 'pln';
  // How amounts are written: "£19", "119 zł".
  locale: 'en-GB' | 'pl-PL';
  timeZone: string;
  // The language Postra starts in until somebody picks another.
  language: Language;
  // Whether a browser asking for another language gets it on a first visit.
  followsBrowserLanguage: boolean;
  // The public site, with the terms the checkout links to.
  site: string;
  // ISO country, where a customer is taken to be until Stripe knows better.
  country: 'GB' | 'PL';
  // Stripe Tax is always on here. Elsewhere STRIPE_TAX_ENABLED decides.
  alwaysCollectsTax: boolean;
  // The VAT inside the prices on the plan screen. Set where a business with
  // an EU VAT number buys at the price without VAT; null where there is one
  // price for everybody.
  vatInPrices: number | null;
  // The hold that checks a card, in minor units: Stripe's smallest charge
  // is 2.00 in zloty.
  cardCheckAmount: number;
}

const MARKETS: Record<MarketCode, Market> = {
  uk: {
    code: 'uk',
    currency: 'gbp',
    locale: 'en-GB',
    timeZone: 'Europe/London',
    language: 'en',
    followsBrowserLanguage: true,
    site: 'https://postra.co.uk',
    country: 'GB',
    alwaysCollectsTax: false,
    vatInPrices: null,
    cardCheckAmount: 100,
  },
  pl: {
    code: 'pl',
    currency: 'pln',
    locale: 'pl-PL',
    timeZone: 'Europe/Warsaw',
    language: 'pl',
    followsBrowserLanguage: false,
    site: 'https://postra.pl',
    country: 'PL',
    alwaysCollectsTax: true,
    vatInPrices: 0.23,
    cardCheckAmount: 200,
  },
};

// A misspelt market must not quietly sell in pounds.
export const marketOf = (code?: string | null): Market => {
  const key = (code || 'uk').trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(MARKETS, key)) {
    throw new Error(
      `MARKET is "${code}"; it must be one of ${Object.keys(MARKETS).join(', ')}`
    );
  }
  return MARKETS[key as MarketCode];
};

// The market of this process. Server side only: the browser gets the code
// through useVariables().market.
export const currentMarket = (): Market => marketOf(process.env.MARKET);

export const collectsTax = (market: Market): boolean =>
  market.alwaysCollectsTax || process.env.STRIPE_TAX_ENABLED === 'true';

const LOCALE_OF_CURRENCY: Record<string, string> = {
  gbp: 'en-GB',
  pln: 'pl-PL',
};

// Minor units to what a customer reads: "£29.00", "96,75 zł".
export const formatMoney = (minor: number, currency: string): string =>
  new Intl.NumberFormat(LOCALE_OF_CURRENCY[currency.toLowerCase()] || 'en-GB', {
    style: 'currency',
    currency: currency.toUpperCase(),
    // Polish leaves four digits together unless told otherwise.
    useGrouping: 'always' as unknown as boolean,
  }).format(minor / 100);

// The same without ".00": "£19", "119 zł".
export const formatWholeMoney = (minor: number, currency: string): string =>
  minor % 100 === 0
    ? formatMoney(minor, currency).replace(/[.,]00(?=\D*$)/, '')
    : formatMoney(minor, currency);

// The first language of an Accept-Language header that Postra is offered in:
// "fr,pl;q=0.9,en;q=0.8" reads Postra in Polish. The pages and the account
// mails both ask here, so they never disagree.
export const browserLanguage = (header?: string | null): Language | undefined =>
  String(header || '')
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.trim().toLowerCase().split(';');
      const quality = params.find((param) => param.trim().startsWith('q='));
      const q = quality ? Number(quality.trim().slice(2)) : 1;
      return { language: tag.split('-')[0], q: Number.isNaN(q) ? 0 : q };
    })
    .filter(({ q }) => q > 0)
    .sort((a, b) => b.q - a.q)
    .map(({ language }) => language)
    .find(isLanguage);

// The language of somebody who has not picked one.
export const firstLanguage = (
  market: Market,
  acceptLanguage?: string | null
): Language =>
  (market.followsBrowserLanguage && browserLanguage(acceptLanguage)) ||
  market.language;
