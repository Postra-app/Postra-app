import { marketOf } from '@gitroom/helpers/market/market';
import { planAmount, sellsNet } from './plan.prices';

const uk = marketOf('uk');
const pl = marketOf('pl');

describe('plan prices', () => {
  it('stay £19, £29 and £79 in the UK, whoever buys', () => {
    for (const buyer of ['consumer', 'business'] as const) {
      expect(['STANDARD', 'PRO', 'ULTIMATE'].map((t) => planAmount(t, 'MONTHLY', uk, buyer))).toEqual([1900, 2900, 7900]);
      expect(['STANDARD', 'PRO', 'ULTIMATE'].map((t) => planAmount(t, 'YEARLY', uk, buyer))).toEqual([19000, 29000, 79000]);
    }
    expect(sellsNet(uk)).toBe(false);
  });

  it('are 119, 189 and 499 zł with VAT in Poland, a year for ten months', () => {
    expect(['STANDARD', 'PRO', 'ULTIMATE'].map((t) => planAmount(t, 'MONTHLY', pl))).toEqual([11900, 18900, 49900]);
    expect(['STANDARD', 'PRO', 'ULTIMATE'].map((t) => planAmount(t, 'YEARLY', pl))).toEqual([119000, 189000, 499000]);
  });

  it('leave the 23% VAT out for a business there', () => {
    expect(['STANDARD', 'PRO', 'ULTIMATE'].map((t) => planAmount(t, 'MONTHLY', pl, 'business'))).toEqual([9675, 15366, 40569]);
    expect(['STANDARD', 'PRO', 'ULTIMATE'].map((t) => planAmount(t, 'YEARLY', pl, 'business'))).toEqual([96748, 153659, 405691]);
  });

  it('do not make up a price for a plan the market does not sell', () => {
    expect(() => planAmount('TEAM', 'MONTHLY', pl)).toThrow('no price in pl');
  });
});
