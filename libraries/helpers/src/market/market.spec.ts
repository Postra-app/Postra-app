import {
  collectsTax,
  currentMarket,
  formatMoney,
  formatWholeMoney,
  marketOf,
} from '@gitroom/helpers/market/market';

const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');

describe('market', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('is the UK unless the deployment says otherwise', () => {
    delete process.env.MARKET;
    expect(currentMarket().code).toBe('uk');
    process.env.MARKET = '';
    expect(currentMarket().code).toBe('uk');
    process.env.MARKET = 'PL';
    expect(currentMarket().currency).toBe('pln');
  });

  it('links to the terms of the country it sells in', () => {
    expect(marketOf('uk').site).toBe('https://postra.co.uk');
    expect(marketOf('pl').site).toBe('https://postra.pl');
  });

  it('refuses a market it does not know instead of selling in pounds', () => {
    expect(() => marketOf('poland')).toThrow('MARKET is "poland"');
    expect(() => marketOf('constructor')).toThrow('must be one of uk, pl');
  });

  it('collects tax in Poland always, in the UK only when switched on', () => {
    delete process.env.STRIPE_TAX_ENABLED;
    expect(collectsTax(marketOf('pl'))).toBe(true);
    expect(collectsTax(marketOf('uk'))).toBe(false);
    process.env.STRIPE_TAX_ENABLED = 'true';
    expect(collectsTax(marketOf('uk'))).toBe(true);
  });

  it.each([
    [1900, 'gbp', '£19.00', '£19'],
    [1950, 'gbp', '£19.50', '£19.50'],
    [0, 'gbp', '£0.00', '£0'],
    [11900, 'pln', '119,00 zł', '119 zł'],
    [9675, 'pln', '96,75 zł', '96,75 zł'],
    [499000, 'pln', '4 990,00 zł', '4 990 zł'],
    [100000, 'pln', '1 000,00 zł', '1 000 zł'],
  ])('writes %s %s as %s and %s', (minor, currency, exact, whole) => {
    expect(plain(formatMoney(minor, currency))).toBe(exact);
    expect(plain(formatWholeMoney(minor, currency))).toBe(whole);
  });
});
