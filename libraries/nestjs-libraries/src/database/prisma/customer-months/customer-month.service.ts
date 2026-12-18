import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Stripe from 'stripe';
import {
  PrismaService,
  readInOneSnapshot,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import {
  costOfUsage,
  marginReport,
  marginSettings,
  UsageRow,
} from '@gitroom/nestjs-libraries/ai-cost/ai-cost';
import {
  aiCostParts,
  appleHadPaid,
  appleMonth,
  customerKind,
  incomeInMonth,
  leftPence,
  monthIndex,
  monthName,
  monthStart,
  parseMonth,
  paysPerMonth,
  PlanPayment,
  xCostUsd,
} from '@gitroom/nestjs-libraries/ai-cost/customer-month';
import { pricing } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { planPayments } from '@gitroom/nestjs-libraries/services/stripe.plan-payments';

// A month is closed on the 3rd of the next one: by then its last day's AI
// usage is in and Stripe has settled its payments.
const CLOSING_DAY = 3;

const readPayments = async (customer: string): Promise<PlanPayment[]> =>
  process.env.STRIPE_SECRET_KEY
    ? planPayments(new Stripe(process.env.STRIPE_SECRET_KEY), customer)
    : [];

/** What each organisation pays and costs (CustomerMonth), and the margin guard. */
@Injectable()
export class CustomerMonthService {
  constructor(private _prisma: PrismaService) {}

  /**
   * The daily run: the current month again, and every earlier month still
   * open, starting with last month; from the 3rd on, the earlier ones close.
   */
  async record(now = new Date(), payments = readPayments) {
    const current = monthIndex(now);
    const last = monthName(current - 1);
    const open = await this._prisma.customerMonth.findMany({
      where: { closedAt: null, month: { lt: monthName(current) } },
      distinct: ['month'],
      select: { month: true },
    });
    const lastIsClosed = await this._prisma.customerMonth.findFirst({
      where: { month: last, closedAt: { not: null } },
      select: { id: true },
    });
    const earlier = new Set(open.map((o) => o.month));
    if (!lastIsClosed) earlier.add(last);
    const closed: string[] = [];
    let rows = 0;
    for (const month of [...earlier].sort()) {
      rows += await this._recordMonth(parseMonth(month)!, current, payments);
      if (parseMonth(month)! < current - 1 || now.getUTCDate() >= CLOSING_DAY) {
        await this._prisma.customerMonth.updateMany({
          where: { month, closedAt: null },
          data: { closedAt: now },
        });
        closed.push(month);
      }
    }
    rows += await this._recordMonth(current, current, payments);
    return { rows, closed };
  }

  private async _recordMonth(m: number, current: number, payments: typeof readPayments) {
    const month = monthName(m);
    const within = { gte: monthStart(m), lt: monthStart(m + 1) };
    const { usdPerGbp } = marginSettings();
    const usage = await this._usageByOrg(within);
    const published: Prisma.PostWhereInput = {
      state: 'PUBLISHED',
      publishDate: within,
      releaseId: { not: null },
      integration: { providerIdentifier: 'x' },
    };
    const onX = await this._postsByOrg(published);
    const withLink = await this._postsByOrg({
      ...published,
      parentPostId: null,
      OR: [{ content: { contains: 'https://' } }, { content: { contains: 'http://' } }],
    });
    const storage = new Map(
      (
        await this._prisma.media.groupBy({
          by: ['organizationId'],
          where: { deletedAt: null },
          _sum: { fileSize: true },
        })
      ).map((r) => [r.organizationId, r._sum.fileSize ?? 0])
    );
    const recorded = new Map(
      (
        await this._prisma.customerMonth.findMany({
          where: { month, organizationId: { not: null } },
          select: {
            organizationId: true,
            closedAt: true,
            incomePence: true,
            feePence: true,
            paysPence: true,
          },
        })
      ).map((r) => [r.organizationId, r])
    );
    let rows = 0;
    for (const org of await this._organizations(monthStart(m + 1))) {
      const before = recorded.get(org.id);
      if (before?.closedAt) continue;
      const paid = org.paymentId ? await payments(org.paymentId) : [];
      const money = incomeInMonth(paid, m);
      // Last month's payment stands in for a renewal still to come; a plan
      // that ended, or is now given for free, has none coming.
      let pays = org.plan && !org.given ? paysPerMonth(paid, m) : Math.max(0, money.income);
      if (m < current && before?.incomePence && !money.income && !money.refunded) {
        // An App Store plan is known only as it is today. What an earlier
        // month recorded while it ran stands, also when the plan has ended.
        money.income = before.incomePence;
        money.fee = before.feePence;
        pays = before.paysPence;
      } else if (org.apple && !org.isTrailing && appleHadPaid(org.period!, org.appleExpiresAt, m, current)) {
        const apple = appleMonth(org.plan!, org.period!);
        money.income += apple.income;
        money.fee += apple.fee;
        pays += apple.income;
      }
      const ai = aiCostParts(usage.get(org.id) ?? []);
      const xPosts = onX.get(org.id) ?? 0;
      const aiUsd = ai.aiTextUsd + ai.aiImagesUsd + ai.aiVideosUsd;
      if (!org.plan && !money.income && !money.refunded && !aiUsd && !xPosts) continue;
      const data = {
        kind: customerKind({
          internal: org.internal,
          pays: pays > 0 || money.income !== 0,
          isTrailing: org.isTrailing,
          hasPlan: !!org.plan,
        }),
        plan: org.plan,
        incomePence: money.income,
        refundedPence: money.refunded,
        feePence: money.fee,
        paysPence: pays,
        ...ai,
        xPosts,
        xUsd: xCostUsd(xPosts, withLink.get(org.id) ?? 0),
        storageMb: Math.round((storage.get(org.id) ?? 0) / 1_000_000),
        usdPerGbp,
      };
      // An organisation deleted while this runs has no row to write.
      const still = await this._prisma.organization.count({ where: { id: org.id } });
      if (!still) continue;
      // The daily run and the button can overlap: only an open row is written,
      // in one statement, so a month closed in between keeps its numbers.
      const { count } = await this._prisma.customerMonth.updateMany({
        where: { month, organizationId: org.id, closedAt: null },
        data,
      });
      if (!count) {
        try {
          await this._prisma.customerMonth.createMany({
            data: [{ month, organizationId: org.id, ...data }],
            skipDuplicates: true,
          });
        } catch (err) {
          // Deleted between the check above and this write: still nothing to
          // keep. Any other failure is a real one.
          if ((err as { code?: string })?.code !== 'P2003') throw err;
          const gone = !(await this._prisma.organization.count({ where: { id: org.id } }));
          if (!gone) throw err;
          continue;
        }
      }
      rows++;
    }
    return rows;
  }

  /** One month for the admin screen, the least left first. */
  async report(month = monthName(monthIndex(new Date()))) {
    const m = parseMonth(month);
    if (m === undefined) return undefined;
    const stored = await readInOneSnapshot(this._prisma, (tx) =>
      tx.customerMonth.findMany({
        where: { month },
        include: { organization: { select: { name: true } } },
      })
    );
    const { usdPerGbp, threshold, freeLimitGbp } = marginSettings();
    const rows = stored
      .map(({ organization, ...row }) => ({
        ...row,
        name: organization?.name ?? null,
        leftPence: leftPence(row),
      }))
      .sort((a, b) => a.leftPence - b.leftPence);
    // AI used by an organisation deleted since, or by nobody signed in. Usage
    // rows are kept for about a year, so an old month may show less here. An
    // organisation that is still here has its own row from the next run on.
    const byOrg = await this._usageByOrg({ gte: monthStart(m), lt: monthStart(m + 1) });
    const here = await this._prisma.organization.findMany({
      where: { id: { in: [...byOrg.keys()].filter((id): id is string => !!id) } },
      select: { id: true },
    });
    here.forEach(({ id }) => byOrg.delete(id));
    const recorded = rows
      .filter((r) => !r.organizationId)
      .reduce((s, r) => s + r.aiTextUsd + r.aiImagesUsd + r.aiVideosUsd, 0);
    const months = await this._prisma.customerMonth.findMany({
      distinct: ['month'],
      orderBy: { month: 'desc' },
      select: { month: true },
    });
    return {
      month,
      months: months.map((x) => x.month),
      usdPerGbp,
      threshold,
      freeLimitGbp,
      fixedCostsGbp: Number(process.env.MARGIN_FIXED_COSTS_GBP) || null,
      updatedAt: rows.length ? new Date(Math.max(...rows.map((r) => +r.updatedAt))) : null,
      closedAt: rows.length && rows.every((r) => r.closedAt) ? rows[0].closedAt : null,
      otherAiUsd: Math.max(0, costOfUsage([...byOrg.values()].flat()).usd - recorded),
      rows,
    };
  }

  /**
   * The margin guard: each organisation's AI cost over the last 30 days
   * against what it really pays (ai-cost.ts).
   */
  async marginReport(days = 30, now = new Date()) {
    const usage = await this._usageByOrg({ gte: new Date(+now - days * 86_400_000) });
    const costUsdByOrg: Record<string, number> = {};
    const unknownModels = new Set<string>();
    for (const [id, rows] of usage) {
      if (!id) continue;
      const cost = costOfUsage(rows);
      costUsdByOrg[id] = cost.usd;
      cost.unknownModels.forEach((model) => unknownModels.add(model));
    }
    const recorded = new Map(
      (
        await this._prisma.customerMonth.findMany({
          where: { month: monthName(monthIndex(now)), organizationId: { in: Object.keys(costUsdByOrg) } },
          select: { organizationId: true, paysPence: true },
        })
      ).map((r) => [r.organizationId, r.paysPence / 100])
    );
    const settings = marginSettings();
    const orgs = (await this._organizations(now)).filter((o) => costUsdByOrg[o.id]);
    return {
      days,
      ...settings,
      unknownModels: [...unknownModels],
      organizations: marginReport(
        orgs.map((o) => {
          // Not recorded yet (signed up since the last daily run): a plan that
          // is billed counts at its list price until the payment is read.
          const billed = !o.given && !o.isTrailing && (o.apple || !!o.paymentId);
          const plan = o.plan ? pricing[o.plan] : undefined;
          const listed = billed && plan ? (o.period === 'YEARLY' ? plan.year_price / 12 : plan.month_price) : 0;
          const paysGbp = recorded.get(o.id) ?? listed;
          return {
            id: o.id,
            name: o.name,
            tier: o.plan,
            kind: customerKind({ ...o, pays: paysGbp > 0, hasPlan: !!o.plan }),
            paysGbp,
          };
        }),
        costUsdByOrg,
        settings
      ),
    };
  }

  private async _organizations(createdBefore: Date) {
    // The operator's own: an administrator is a member, or the address is on
    // the domain the app sends its mail from.
    const domain = (process.env.EMAIL_FROM_ADDRESS || '').split('@')[1]?.toLowerCase();
    // Organisations come and go while this is read (readInOneSnapshot).
    const orgs = await readInOneSnapshot(this._prisma, (tx) =>
      tx.organization.findMany({
        where: { createdAt: { lte: createdBefore } },
        select: {
          id: true,
          name: true,
          paymentId: true,
          isTrailing: true,
          subscription: {
            select: {
              subscriptionTier: true,
              period: true,
              isLifetime: true,
              compReason: true,
              deletedAt: true,
              appleOriginalTransactionId: true,
              appleExpiresAt: true,
            },
          },
          users: { select: { user: { select: { isSuperAdmin: true, email: true } } } },
        },
      })
    );
    return orgs.map(({ subscription, users, ...org }) => {
      const live = subscription && !subscription.deletedAt ? subscription : null;
      return {
        ...org,
        plan: live ? (live.subscriptionTier as string) : null,
        period: live ? (live.period as string) : null,
        given: !!live && (live.isLifetime || !!live.compReason),
        apple: !!live?.appleOriginalTransactionId,
        appleExpiresAt: live?.appleExpiresAt ?? null,
        internal: users.some(
          ({ user }) =>
            user.isSuperAdmin || (!!domain && !!user.email?.toLowerCase().endsWith(`@${domain}`))
        ),
      };
    });
  }

  private async _usageByOrg(createdAt: { gte: Date; lt?: Date }) {
    const byOrg = new Map<string | null, UsageRow[]>();
    const rows = await this._prisma.aiUsage.groupBy({
      by: ['organizationId', 'model', 'unit'],
      where: { createdAt },
      _sum: { inputAmount: true, cachedAmount: true, outputAmount: true },
    });
    for (const { organizationId, model, unit, _sum } of rows) {
      byOrg.set(organizationId, [...(byOrg.get(organizationId) ?? []), { model, unit, ..._sum }]);
    }
    return byOrg;
  }

  private async _postsByOrg(where: Prisma.PostWhereInput) {
    const rows = await this._prisma.post.groupBy({ by: ['organizationId'], where, _count: { _all: true } });
    return new Map(rows.map((r) => [r.organizationId, r._count._all]));
  }
}
