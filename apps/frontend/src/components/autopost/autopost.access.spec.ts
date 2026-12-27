import { pricing } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { autopostAccess } from '@gitroom/frontend/components/autopost/autopost.access';

describe('autopostAccess', () => {
  it('Starter allows five feeds, then is at its limit', () => {
    expect(autopostAccess(pricing.STANDARD, 4)).toMatchObject({
      included: true,
      limit: 5,
      atLimit: false,
    });
    expect(autopostAccess(pricing.STANDARD, 5)).toMatchObject({ atLimit: true });
  });

  it('a plan without Auto Post does not include it', () => {
    expect(autopostAccess(pricing.FREE, 0)).toMatchObject({
      included: false,
      atLimit: false,
    });
  });

  it('Pro allows ten feeds, then is at its limit', () => {
    expect(autopostAccess(pricing.PRO, 9)).toMatchObject({
      included: true,
      limit: 10,
      atLimit: false,
    });
    expect(autopostAccess(pricing.PRO, 10).atLimit).toBe(true);
  });

  it('Business allows twenty-five', () => {
    expect(autopostAccess(pricing.ULTIMATE, 24).atLimit).toBe(false);
    expect(autopostAccess(pricing.ULTIMATE, 25).atLimit).toBe(true);
  });

  it('a flag without a feed allowance is not access', () => {
    expect(autopostAccess({ autoPost: true, autoPostLimit: 0 }, 0).included).toBe(false);
    expect(autopostAccess(undefined, 0).included).toBe(false);
  });
});
