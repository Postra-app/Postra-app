'use client';

import { FC } from 'react';
import clsx from 'clsx';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { usePlanPrice } from '@gitroom/frontend/components/billing/plan.price';
import type {
  Buyer,
  PlanPeriod,
} from '@gitroom/nestjs-libraries/database/prisma/subscriptions/plan.prices';

// Where prices include VAT, a business with an EU VAT number buys without it.
// The choice comes before the payment form: Stripe fixes the price when the
// form opens.

export const BuyerSwitch: FC<{
  buyer: Buyer;
  onChange: (buyer: Buyer) => void;
}> = ({ buyer, onChange }) => {
  const t = useT();
  const options: [Buyer, string][] = [
    ['consumer', t('billing_buyer_price_with_vat', 'Price with VAT')],
    ['business', t('billing_buyer_eu_vat', 'Business with an EU VAT number')],
  ];
  return (
    <div className="mt-[24px]">
      <div className="flex gap-[8px] mobile:flex-col" data-testid="buyer-switch">
        {options.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={buyer === value}
            onClick={() => onChange(value)}
            className={clsx(
              'flex-1 min-h-[44px] px-[16px] py-[10px] rounded-[12px] border-[1.5px] text-[15px] font-medium focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-[#618DFF]',
              buyer === value ? 'border-[#618DFF]' : 'border-newColColor'
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {buyer === 'business' && (
        <p className="mt-[12px] text-[14px] text-newTextColor/70">
          {t(
            'billing_buyer_eu_vat_note',
            'You pay the net price and account for the VAT yourself (reverse charge). The number must be active in the EU register, VIES.'
          )}
        </p>
      )}
    </div>
  );
};

/** Under the plans: the VAT is in the price, and what a business pays. */
export const VatNote: FC<{ tier: string; period: PlanPeriod }> = ({
  tier,
  period,
}) => {
  const t = useT();
  const { market, plan } = usePlanPrice();
  return (
    <div data-testid="vat-note" className="mt-[12px] text-[14px] text-newTextColor/70">
      {t(
        'billing_vat_note',
        'Prices include {{vat}}% VAT. Net price: {{net}}. A business with an EU VAT number pays the net price.',
        {
          vat: Math.round((market.vatInPrices ?? 0) * 100),
          net: plan(tier, period, 'business'),
        }
      )}
    </div>
  );
};
