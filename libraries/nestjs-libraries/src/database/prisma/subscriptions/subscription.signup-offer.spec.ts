// Same stubs as subscription.comp-terms.spec.ts: the real modules drag ESM
// into jest.
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service',
  () => ({ IntegrationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service',
  () => ({ OrganizationService: class {} })
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service',
  () => ({ NotificationService: class {} })
);
jest.mock('@gitroom/nestjs-libraries/redis/auth-context.cache', () => ({
  bustAuthContextCacheForUsers: jest.fn().mockResolvedValue(undefined),
}));

import { Logger } from '@nestjs/common';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';

// An offer link is sent to one company: whoever signs up through it before
// its last day gets a plan free for some months, without a card. Before it,
// a free plan could only be promised to an email address we already knew.

const SIGNED_UP = new Date('2027-01-05T10:00:00Z');
const OFFER = {
  id: 'offer-1',
  code: 'a1b2c3d4e5f6a1b2c3d4e5f6',
  tier: 'ULTIMATE',
  months: 3,
  createdById: 'admin-1',
  expiresAt: new Date('2027-01-08T23:59:59.999Z'),
  consumedAt: null as Date | null,
};

const build = (over: Record<string, any> = {}) => {
  const repository = {
    getPaymentId: jest.fn().mockResolvedValue(null),
    createOrUpdateSubscription: jest.fn().mockResolvedValue({}),
    getSubscriptionByOrgId: jest.fn().mockResolvedValue(null),
    getOrganizationByCustomerId: jest.fn().mockResolvedValue(null),
    createSignupOffer: jest.fn().mockImplementation(async (d) => ({ id: 'offer-1', ...d })),
    deleteOpenSignupOffer: jest.fn().mockResolvedValue({ count: 1 }),
    signupOfferOf: jest.fn().mockResolvedValue({ code: OFFER.code, signedUpAt: SIGNED_UP }),
    // As the query does: only an unused offer whose last day is after `at`.
    findOpenSignupOffer: jest
      .fn()
      .mockImplementation(async (code: string, at: Date) =>
        code === OFFER.code && OFFER.expiresAt > at ? OFFER : null
      ),
    ...over,
  };
  const integrationService = {
    getIntegrationsList: jest.fn().mockResolvedValue([]),
    disableIntegrations: jest.fn().mockResolvedValue(undefined),
    changeActiveCron: jest.fn().mockResolvedValue(undefined),
  };
  const organizationService = {
    reconcileTeamSeats: jest.fn().mockResolvedValue(undefined),
    getOrgById: jest.fn().mockResolvedValue({ id: 'org-1', paymentId: null }),
  };
  const auditService = { record: jest.fn() };
  const notificationService = { welcome: jest.fn().mockResolvedValue(true) };
  const service = new SubscriptionService(
    repository as any,
    integrationService as any,
    organizationService as any,
    auditService as any,
    {} as any,
    notificationService as any
  );
  return { service, repository, auditService, notificationService };
};

const compOf = (repository: any) =>
  repository.createOrUpdateSubscription.mock.calls[0][10];

describe('making an offer link', () => {
  it('stores a code of lower-case letters and digits, the plan, the months and the last day', async () => {
    const { service, repository, auditService } = build();
    const before = Date.now();
    const offer = await service.createSignupOffer(
      'ULTIMATE',
      { months: 3, days: 7, note: '  Example Agency Ltd ' },
      'admin-1'
    );
    const stored = repository.createSignupOffer.mock.calls[0][0];
    expect(stored).toMatchObject({
      tier: 'ULTIMATE',
      months: 3,
      note: 'Example Agency Ltd',
      createdById: 'admin-1',
    });
    // The code rides through sign-up with the campaign labels, which keep
    // only such values.
    expect(stored.code).toMatch(/^[a-z0-9]{24}$/);
    // The whole seventh day counts.
    const days = (stored.expiresAt.getTime() - before) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(7);
    expect(days).toBeLessThan(8);
    expect(stored.expiresAt.toISOString()).toMatch(/T23:59:59\.999Z$/);
    expect(offer.id).toBe('offer-1');
    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'subscription.offer', userId: 'admin-1' })
    );
  });

  it('two links never share a code', async () => {
    const { service, repository } = build();
    await service.createSignupOffer('PRO', { months: 1, days: 2 }, 'admin-1');
    await service.createSignupOffer('PRO', { months: 1, days: 2 }, 'admin-1');
    const [a, b] = repository.createSignupOffer.mock.calls.map((c: any) => c[0].code);
    expect(a).not.toBe(b);
  });

  it.each([
    ['an unknown plan', 'FREE', { months: 3, days: 7 }],
    ['no end ("until revoked")', 'PRO', { months: null, days: 7 }],
    ['a length outside the list', 'PRO', { months: 2, days: 7 }],
    ['a link that never stops working', 'PRO', { months: 3, days: null }],
    ['a validity outside the list', 'PRO', { months: 3, days: 365 }],
  ])('refuses %s with 400 and stores nothing', async (_name, tier, terms) => {
    const { service, repository } = build();
    await expect(service.createSignupOffer(tier, terms as any, 'admin-1')).rejects.toMatchObject({
      status: 400,
    });
    expect(repository.createSignupOffer).not.toHaveBeenCalled();
  });

  it('a note that is not a text is dropped, not an error', async () => {
    const { service, repository } = build();
    await service.createSignupOffer('PRO', { months: 3, days: 7, note: { a: 1 } as any }, 'admin-1');
    expect(repository.createSignupOffer.mock.calls[0][0].note).toBeNull();
  });
});

describe('what the sign-up page is told about a link', () => {
  it('a good code gives the plan name customers know, the months and the last day', async () => {
    const { service } = build();
    await expect(service.describeSignupOffer(OFFER.code, SIGNED_UP)).resolves.toEqual({
      plan: 'Business',
      months: 3,
      expiresAt: OFFER.expiresAt,
    });
  });

  it.each([
    ['an unknown code', 'ffffffffffffffffffffffff', SIGNED_UP],
    ['a code past its last day', OFFER.code, new Date('2027-01-09T00:00:00Z')],
    ['something that is not a code', 'https://example.com/?a=1', SIGNED_UP],
    ['nothing', undefined, SIGNED_UP],
  ])('%s reads as no offer', async (_name, code, now) => {
    const { service } = build();
    await expect(service.describeSignupOffer(code, now as Date)).resolves.toBeNull();
  });
});

// The link is claimed by the same write as the plan (the repository puts both
// in one transaction, proved on a real database by the stack test), so a
// link is never used up without its plan and never gives two.
const claimOf = (repository: any) =>
  repository.createOrUpdateSubscription.mock.calls[0][12];
const refusal = (code: string) => Object.assign(new Error(code), { code });

describe('the plan of an offer link', () => {
  const ON_TIME = new Date('2027-01-06T09:00:00Z');

  it('goes on the organisation made through the link, for the months of the offer, without a card', async () => {
    const { service, repository, auditService, notificationService } = build();
    const before = Date.now();
    await expect(service.applySignupOffer('org-1', ON_TIME)).resolves.toBe(true);
    expect(repository.createOrUpdateSubscription).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(repository.createOrUpdateSubscription.mock.calls[0])).toContain('ULTIMATE');
    // The claim rides with the plan: one transaction in the repository.
    expect(claimOf(repository)).toEqual({ offerId: 'offer-1', signedUpAt: SIGNED_UP });
    const comp = compOf(repository);
    expect(comp.reason).toBe('offer');
    const days = (comp.endsAt.getTime() - before) / 86_400_000;
    expect(days).toBeGreaterThan(88);
    expect(days).toBeLessThan(93);
    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'subscription.offer.applied', organizationId: 'org-1' })
    );
    // No trial and no payment, so the welcome mail goes out here.
    expect(notificationService.welcome).toHaveBeenCalledWith('org-1');
  });

  it('an organisation that did not come through a link gets nothing', async () => {
    const { service, repository } = build({ signupOfferOf: jest.fn().mockResolvedValue(null) });
    await expect(service.applySignupOffer('org-1', ON_TIME)).resolves.toBe(false);
    expect(repository.findOpenSignupOffer).not.toHaveBeenCalled();
    expect(repository.createOrUpdateSubscription).not.toHaveBeenCalled();
  });

  it('counts the day of the sign-up, not of the activation', async () => {
    // Signed up on the last day; the activation link is opened two days later.
    const lastDay = new Date('2027-01-08T22:00:00Z');
    const { service } = build({
      signupOfferOf: jest.fn().mockResolvedValue({ code: OFFER.code, signedUpAt: lastDay }),
    });
    await expect(service.applySignupOffer('org-1', new Date('2027-01-10T08:00:00Z'))).resolves.toBe(true);
  });

  it('an account that becomes active more than a week after the last day gets the usual account', async () => {
    const { service, repository } = build();
    await expect(service.applySignupOffer('org-1', new Date('2027-01-16T00:00:00Z'))).resolves.toBe(false);
    expect(repository.createOrUpdateSubscription).not.toHaveBeenCalled();
    // The last moment of the grace still counts.
    await expect(service.applySignupOffer('org-1', new Date('2027-01-15T23:59:59Z'))).resolves.toBe(true);
  });

  it('a sign-up after the last day gets the usual account, not the plan', async () => {
    const late = new Date('2027-01-09T00:00:01Z');
    const { service, repository } = build({
      signupOfferOf: jest.fn().mockResolvedValue({ code: OFFER.code, signedUpAt: late }),
    });
    await expect(service.applySignupOffer('org-1', late)).resolves.toBe(false);
    expect(repository.createOrUpdateSubscription).not.toHaveBeenCalled();
  });

  it.each([
    ['another organisation claimed the link first', 'P2025'],
    ['the organisation already has, or had, a plan', 'P2002'],
  ])('when the write refuses because %s, nothing is given and nothing is logged as a fault', async (_name, code) => {
    const { service, auditService, notificationService } = build({
      createOrUpdateSubscription: jest.fn().mockRejectedValue(refusal(code)),
    });
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      await expect(service.applySignupOffer('org-2', ON_TIME)).resolves.toBe(false);
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
    expect(auditService.record).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'subscription.offer.applied' })
    );
    expect(notificationService.welcome).not.toHaveBeenCalled();
  });

  it('a plan already in force stays and the link is not touched', async () => {
    const { service, repository } = build({
      getSubscriptionByOrgId: jest.fn().mockResolvedValue({ subscriptionTier: 'PRO' }),
    });
    await expect(service.applySignupOffer('org-1', ON_TIME)).resolves.toBe(false);
    expect(repository.createOrUpdateSubscription).not.toHaveBeenCalled();
  });

  it('a failed write never fails the sign-up, is logged, and the next try gives the plan', async () => {
    const write = jest.fn().mockRejectedValueOnce(new Error('database away')).mockResolvedValue({});
    const { service } = build({ createOrUpdateSubscription: write });
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      await expect(service.applySignupOffer('org-1', ON_TIME)).resolves.toBe(false);
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('[offer] not applied to org-1'));
    } finally {
      logged.mockRestore();
    }
    // The activation link opened again, or a password reset, asks once more.
    await expect(service.applySignupOffer('org-1', ON_TIME)).resolves.toBe(true);
  });
});
