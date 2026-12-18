import { CustomerMonthService } from './customer-month.service';
import { PlanPayment } from '@gitroom/nestjs-libraries/ai-cost/customer-month';

type Row = Record<string, any>;

// Just enough of a database: the month rows are kept, the rest is given.
const database = (orgs: Row[], usage: Row[] = []) => {
  const rows: Row[] = [];
  const matches = (r: Row, where: Row = {}) =>
    (where.month === undefined ||
      (typeof where.month === 'string' ? r.month === where.month : r.month < where.month.lt)) &&
    (typeof where.organizationId !== 'string' || r.organizationId === where.organizationId) &&
    (where.closedAt === undefined || (where.closedAt === null ? !r.closedAt : !!r.closedAt));
  const prisma: Row = {
    customerMonth: {
      findMany: async ({ where }: Row) => rows.filter((r) => matches(r, where)),
      findFirst: async ({ where }: Row) => rows.find((r) => matches(r, where)) ?? null,
      updateMany: async ({ where, data }: Row) => {
        const found = rows.filter((r) => matches(r, where));
        found.forEach((r) => Object.assign(r, data));
        return { count: found.length };
      },
      createMany: async ({ data }: Row) => {
        for (const row of data) {
          if (!rows.some((r) => r.month === row.month && r.organizationId === row.organizationId)) {
            rows.push({ closedAt: null, ...row });
          }
        }
      },
    },
    aiUsage: {
      groupBy: async ({ where }: Row) =>
        usage
          .filter((u) => u.at >= where.createdAt.gte && (!where.createdAt.lt || u.at < where.createdAt.lt))
          .map((u) => ({ organizationId: u.organizationId, model: 'veo3_lite', unit: 'videos', _sum: { inputAmount: u.clips } })),
    },
    post: { groupBy: async (): Promise<Row[]> => [] },
    media: { groupBy: async (): Promise<Row[]> => [{ organizationId: 'payer', _sum: { fileSize: 185_000_000 } }] },
    organization: { findMany: async () => orgs, count: async () => 1 },
    $transaction: async (run: (tx: Row) => unknown) => run(prisma),
  };
  return { prisma, rows, service: new CustomerMonthService(prisma as any) };
};

const org = (id: string, over: Row = {}) => ({
  id,
  name: id,
  paymentId: null as string | null,
  isTrailing: false,
  subscription: { subscriptionTier: 'STANDARD', period: 'MONTHLY', isLifetime: false, compReason: null as string | null, deletedAt: null as Date | null, appleOriginalTransactionId: null as string | null, appleExpiresAt: null as Date | null },
  users: [{ user: { isSuperAdmin: false, email: `${id}@example.com` } }],
  ...over,
});
const gift = (id: string, over: Row = {}) => org(id, { subscription: { ...org(id).subscription, subscriptionTier: 'PRO', compReason: 'guest' }, ...over });
const paid: PlanPayment = { paidAt: new Date('2026-12-09T19:00:00Z'), months: 1, amount: 1900, fee: 73, back: [] };
const payments = async (customer: string) => (customer === 'cus_payer' ? [paid] : []);
const at = (day: string) => new Date(`${day}T10:00:00Z`);

describe('customer months', () => {
  it('records the payment, the fee and the AI of the month, and who pays nothing', async () => {
    const { rows, service } = database(
      [org('payer', { paymentId: 'cus_payer' }), gift('guest'), org('trial', { isTrailing: true, paymentId: 'cus_trial' })],
      [{ organizationId: 'payer', clips: 4, at: at('2026-12-10') }]
    );
    await service.record(at('2026-12-16'), payments);
    const december = (id: string) => rows.find((r) => r.month === '2026-12' && r.organizationId === id);
    expect(december('payer')).toMatchObject({ kind: 'PAID', plan: 'STANDARD', incomePence: 1900, feePence: 73, paysPence: 1900, storageMb: 185, closedAt: null });
    expect(december('payer')!.aiVideosUsd).toBeCloseTo(0.7, 6);
    expect(december('guest')).toMatchObject({ kind: 'FREE', plan: 'PRO', incomePence: 0, paysPence: 0 });
    expect(december('trial')).toMatchObject({ kind: 'TRIAL', incomePence: 0 });
  });

  it('skips an organisation deleted between the check and the write, and still records the rest', async () => {
    const { prisma, rows, service } = database([gift('gone'), gift('stays')]);
    const deleted = new Set<string>();
    prisma.organization.count = async ({ where }: Row) => (deleted.has(where.id) ? 0 : 1);
    const create = prisma.customerMonth.createMany;
    prisma.customerMonth.createMany = async (args: Row) => {
      if (args.data[0].organizationId === 'gone') {
        deleted.add('gone');
        throw Object.assign(new Error('Foreign key constraint violated'), { code: 'P2003' });
      }
      return create(args);
    };
    await service.record(at('2026-12-16'), payments);
    expect(rows.some((r) => r.organizationId === 'gone')).toBe(false);
    expect(rows.filter((r) => r.month === '2026-12').map((r) => r.organizationId)).toEqual(['stays']);
  });

  it('does not hide a foreign key failure of an organisation that still exists', async () => {
    const { prisma, service } = database([gift('here')]);
    prisma.customerMonth.createMany = async () => {
      throw Object.assign(new Error('Foreign key constraint violated'), { code: 'P2003' });
    };
    await expect(service.record(at('2026-12-16'), payments)).rejects.toThrow('Foreign key');
  });

  it('closes a month on the 3rd of the next one and never changes it again', async () => {
    const usage = [{ organizationId: 'payer', clips: 4, at: at('2026-12-31') }];
    const { rows, service } = database([org('payer', { paymentId: 'cus_payer' })], usage);
    expect((await service.record(at('2027-01-02'), payments)).closed).toEqual([]);
    expect((await service.record(at('2027-01-03'), payments)).closed).toEqual(['2026-12']);
    const december = { ...rows.find((r) => r.month === '2026-12') };
    expect(december.closedAt).toEqual(at('2027-01-03'));
    usage.push({ organizationId: 'payer', clips: 400, at: at('2026-12-30') });
    expect((await service.record(at('2027-01-04'), payments)).closed).toEqual([]);
    expect(rows.find((r) => r.month === '2026-12')).toEqual(december);
  });

  it('leaves a month alone that another run closed while this one was reading', async () => {
    const { rows, service } = database([org('payer', { paymentId: 'cus_payer' })]);
    await service.record(at('2026-12-16'), payments);
    const december = rows.find((r) => r.month === '2026-12')!;
    const closedMeanwhile = async () => {
      december.closedAt ??= at('2027-01-03');
      return [{ ...paid, amount: 5000 }];
    };
    await service.record(at('2027-01-03'), closedMeanwhile);
    expect(december).toMatchObject({ closedAt: at('2027-01-03'), incomePence: 1900 });
  });

  it('counts an App Store plan in the months it ran, not in the one before', async () => {
    const apple = (over: Row = {}) => ({ subscription: { ...org('x').subscription, appleOriginalTransactionId: 'a1', ...over } });
    const orgs: Row[] = [
      org('ended', apple({ appleExpiresAt: at('2027-01-05') })),
      org('late', { subscription: null }),
      org('new', { subscription: null }),
    ];
    const { rows, service } = database(orgs);
    await service.record(at('2026-12-16'), payments);
    Object.assign(orgs[0], apple({ deletedAt: at('2027-01-02') }));
    Object.assign(orgs[1], apple({ appleExpiresAt: at('2027-01-31') }));
    Object.assign(orgs[2], apple({ appleExpiresAt: at('2027-02-02') }));
    await service.record(at('2027-01-03'), payments);
    const income = (month: string, id: string) =>
      rows.find((r) => r.month === month && r.organizationId === id)?.incomePence ?? 0;
    expect(['ended', 'late', 'new'].map((id) => income('2026-12', id))).toEqual([1900, 1900, 0]);
    expect(['ended', 'late', 'new'].map((id) => income('2027-01', id))).toEqual([0, 1900, 1900]);
  });

  it('calls nobody a payer whose plan has ended or is now given for free', async () => {
    const orgs: Row[] = [
      org('renews', { paymentId: 'cus_payer' }),
      org('left', { paymentId: 'cus_payer', subscription: null }),
      gift('guest', { paymentId: 'cus_payer' }),
    ];
    const { rows, service } = database(orgs, orgs.map((o) => ({ organizationId: o.id, clips: 4, at: at('2027-01-04') })));
    await service.record(at('2027-01-05'), payments);
    const january = rows.filter((r) => r.month === '2027-01').map((r) => [r.organizationId, r.kind, r.paysPence]);
    expect(january).toEqual([['renews', 'PAID', 1900], ['left', 'FREE', 0], ['guest', 'FREE', 0]]);
  });

  it('closes a month the daily run missed for weeks', async () => {
    const { rows, service } = database([org('payer', { paymentId: 'cus_payer' })]);
    await service.record(at('2026-12-16'), payments);
    expect((await service.record(at('2027-02-01'), payments)).closed).toEqual(['2026-12']);
    expect(rows.find((r) => r.month === '2026-12')!.closedAt).toEqual(at('2027-02-01'));
  });

  it('records nothing for the month when the payments cannot be read', async () => {
    const { rows, service } = database([org('payer', { paymentId: 'cus_payer' })]);
    const down = async (): Promise<PlanPayment[]> => {
      throw new Error('Stripe is down');
    };
    await expect(service.record(at('2026-12-16'), down)).rejects.toThrow('Stripe is down');
    expect(rows).toEqual([]);
  });

  it('knows the operator’s own organisations', async () => {
    process.env.EMAIL_FROM_ADDRESS = 'hello@operator.example';
    const { rows, service } = database([
      gift('staff', { users: [{ user: { isSuperAdmin: true, email: 'a@example.com' } }] }),
      gift('demo', { users: [{ user: { isSuperAdmin: false, email: 'Demo@Operator.example' } }] }),
      gift('lookalike', { users: [{ user: { isSuperAdmin: false, email: 'x@notoperator.example' } }] }),
    ]);
    await service.record(at('2026-12-16'), payments);
    delete process.env.EMAIL_FROM_ADDRESS;
    const kinds = rows.filter((r) => r.month === '2026-12').map((r) => [r.organizationId, r.kind]);
    expect(kinds).toEqual([['staff', 'INTERNAL'], ['demo', 'INTERNAL'], ['lookalike', 'FREE']]);
  });
});

describe('AI of deleted organisations and visitors', () => {
  const day = at('2026-12-16');
  // What the admin screen adds under the table, in clips of $0.175.
  const otherClips = async (service: CustomerMonthService) =>
    Math.round((await service.report('2026-12'))!.otherAiUsd / 0.175);

  it('does not take a customer for deleted before the month is worked out, or after their newest clip', async () => {
    const usage = [
      { organizationId: 'payer', clips: 4, at: day },
      { organizationId: 'gone', clips: 2, at: day },
      { organizationId: null, clips: 1, at: day },
    ];
    const { service } = database([org('payer', { paymentId: 'cus_payer' })], usage);
    expect(await otherClips(service)).toBe(3);
    await service.record(day, payments);
    expect(await otherClips(service)).toBe(3);
    usage.push({ organizationId: 'payer', clips: 8, at: day });
    expect(await otherClips(service)).toBe(3);
  });

  it('counts once what a deleted organisation left in the month’s table', async () => {
    const { rows, service } = database([], [{ organizationId: 'gone', clips: 2, at: day }]);
    rows.push({ month: '2026-12', organizationId: null, aiTextUsd: 0, aiImagesUsd: 0, aiVideosUsd: 0.35, incomePence: 0, feePence: 0, xUsd: 0, usdPerGbp: 1.34 });
    expect(await otherClips(service)).toBe(0);
  });
});

describe('the margin guard', () => {
  const usage = (organizationId: string) => ({ organizationId, clips: 60, at: at('2026-12-15') }); // $10.50

  it('compares with what was really paid, and a guest’s plan with an amount', async () => {
    const { service } = database(
      [org('payer', { paymentId: 'cus_payer' }), gift('guest')],
      [usage('payer'), usage('guest')]
    );
    await service.record(at('2026-12-16'), payments);
    const { organizations } = await service.marginReport(30, at('2026-12-16'));
    const row = (id: string) => organizations.find((o) => o.organizationId === id)!;
    expect(row('payer')).toMatchObject({ kind: 'PAID', paysGbp: 19, alert: false });
    expect(row('guest')).toMatchObject({ kind: 'FREE', paysGbp: 0, share: null, alert: true });
  });

  it('takes the list price of a billed plan until the daily run has read its payment', async () => {
    const { service } = database([org('new', { paymentId: 'cus_payer' })], [usage('new')]);
    const { organizations } = await service.marginReport(30, at('2026-12-16'));
    expect(organizations[0]).toMatchObject({ kind: 'PAID', paysGbp: 19 });
  });
});
