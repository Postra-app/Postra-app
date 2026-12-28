import { useMemo } from 'react';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import {
  formatMoney,
  formatWholeMoney,
  marketOf,
} from '@gitroom/helpers/market/market';
import {
  Buyer,
  planAmount,
  PlanPeriod,
  sellsNet,
} from '@gitroom/nestjs-libraries/database/prisma/subscriptions/plan.prices';

// Prices as this deployment's market writes them. The browser knows the
// market only through the variables the server rendered.
export const usePlanPrice = () => {
  const market = marketOf(useVariables().market);
  return useMemo(
    () => ({
      market,
      // Whether a business with an EU VAT number has a price of its own.
      net: sellsNet(market),
      plan: (tier: string, period: PlanPeriod, buyer: Buyer = 'consumer') =>
        formatWholeMoney(planAmount(tier, period, market, buyer), market.currency),
      // Whole units, as /billing/prorate answers.
      exact: (amount: number) =>
        formatMoney(Math.round(amount * 100), market.currency),
      whole: (amount: number) =>
        formatWholeMoney(Math.round(amount * 100), market.currency),
    }),
    [market]
  );
};
