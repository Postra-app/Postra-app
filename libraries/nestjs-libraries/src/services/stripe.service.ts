import Stripe from 'stripe';
import {
  invoiceRows,
  PaymentInvoice,
} from '@gitroom/nestjs-libraries/services/stripe.invoices';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { Organization, User } from '@prisma/client';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { OrganizationService } from '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { BillingSubscribeDto } from '@gitroom/nestjs-libraries/dtos/billing/billing.subscribe.dto';
import {
  planLabel,
  pricing,
  TRIAL_AGENT_MESSAGES,
  TRIAL_AI_ACTIONS_PER_DAY,
  TRIAL_AI_IMAGES,
  TRIAL_CHANNEL_CAP,
  TRIAL_DAYS,
  TRIAL_LIMITS,
  TRIAL_VIDEO_CLIPS,
} from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { isMissingCustomerError } from '@gitroom/nestjs-libraries/services/stripe.errors';
import { trialEmailKey } from '@gitroom/nestjs-libraries/services/trial-identity';
import {
  collectsTax,
  currentMarket,
  formatMoney,
  formatWholeMoney,
} from '@gitroom/helpers/market/market';
import {
  Buyer,
  planAmount,
  sellsNet,
} from '@gitroom/nestjs-libraries/database/prisma/subscriptions/plan.prices';

// One Stripe account serves every B K Company business, so each Postra
// invoice names the trading name itself. STRIPE_INVOICE_FOOTER replaces the
// line where the law asks for more than the name (in the UK, the partners and
// an address for documents: Companies Act 2006, sections 1201 and 1202).
export const postraInvoiceSettings = () => ({
  footer:
    process.env.STRIPE_INVOICE_FOOTER?.trim() ||
    'B K Company trading as Postra',
});

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || 'sk_nothing');

// Shown at the top of Stripe's customer portal (60 characters at most).
export const PORTAL_HEADLINE = 'Postra is a trading name of B K Company';

// Stripe's code for "Software as a service - business use". The EU taxes it
// like the personal-use one.
const PLAN_TAX_CODE = 'txcd_10103001';

// Who the subscription was sold to. The price without VAT is the only one
// that adds tax on top.
const buyerOf = (sub?: Stripe.Subscription | null): Buyer =>
  sub?.items?.data?.[0]?.price?.tax_behavior === 'exclusive'
    ? 'business'
    : 'consumer';

// What a checkout needs for Stripe to work out the VAT: the address typed in
// the payment form goes onto the customer, and a business gives its number.
const checkoutTax = (buyer: Buyer) =>
  collectsTax(currentMarket())
    ? {
        automatic_tax: { enabled: true },
        billing_address_collection: 'auto' as const,
        customer_update: {
          address: 'auto' as const,
          // Stripe asks for it together with tax_id_collection: the company's
          // name goes on the invoice.
          ...(buyer === 'business' ? { name: 'auto' as const } : {}),
        },
        ...(buyer === 'business'
          ? {
              // Stripe refuses `required` in the embedded form, so the form
              // itself insists on the number (TaxIdElement). Without one the
              // VAT is added to the net price: 119 zł again, nothing lost.
              tax_id_collection: { enabled: true },
            }
          : {}),
      }
    : {};

// A subscription that can be charged or cancelled. `incomplete` (first
// payment never went through) and `incomplete_expired` are not: listed first,
// one was cancelled in place of the real subscription — the organisation
// dropped to FREE while the live subscription kept charging (upstream
// ac65e200).
//
// Every subscriptions.list here asks for 100, Stripe's largest page: the
// default of 10, newest first, let ten abandoned checkouts hide the live
// subscription from the duplicate check and the cancel paths.
export const isLiveSubscription = (s: { status: string }) =>
  s.status !== 'canceled' &&
  s.status !== 'incomplete' &&
  s.status !== 'incomplete_expired';

// The latest payment did not go through: cancelling ends such a plan at once
// instead of at the end of the period.
const paymentFailed = (sub: Stripe.Subscription) => {
  const latest = sub.latest_invoice as Stripe.Invoice | null;
  return (
    sub.status === 'past_due' ||
    latest?.status === 'open' ||
    latest?.status === 'uncollectible'
  );
};

// Lowest to highest, for comparing plans.
const TIER_ORDER = ['FREE', 'STANDARD', 'TEAM', 'PRO', 'ULTIMATE'];

// The schedule a subscription is attached to: a downgrade waiting for the
// next billing period.
const scheduleOf = (s: Stripe.Subscription) =>
  typeof s.schedule === 'string' ? s.schedule : s.schedule?.id ?? null;

// A lower plan on a paid (not trialing) subscription starts with the next
// billing period, as the subscription terms say. One rule for the
// quote and for the change itself.
const waitsForRenewal = (
  live: Stripe.Subscription | undefined,
  currentTier: string | undefined,
  billing: string
) =>

  live?.status === 'active' &&
  !!currentTier &&
  TIER_ORDER.indexOf(billing) < TIER_ORDER.indexOf(currentTier);

/** A succeeded charge as Billing and the admin panel list it. */
export type ChargeSummary = {
  id: string;
  amount: number;
  currency: string;
  created: number;
  status: Stripe.Charge['status'];
  refunded: boolean;
  amount_refunded: number;
  description: string | null;
  receipt_url: string | null;
  invoice: string | null;
  invoice_pdf: string | null;
};

// The subscribe request with the campaign the organisation signed up from,
// which goes into the subscription's metadata and the return address as
// `utm`. It is read from the organisation's row, never from the request.
type TrackedSubscribe = BillingSubscribeDto & { utm?: string };

const withSignupSource = (
  body: BillingSubscribeDto,
  org?: { signupSource?: string | null } | null
): TrackedSubscribe => {
  // A client may still send `utm`; it is not part of the request any more.
  const { utm: _sent, ...rest } = body as TrackedSubscribe;
  return org?.signupSource ? { ...rest, utm: org.signupSource } : rest;
};

// The id of a Stripe reference that may be expanded or not.
const idOf = (v?: string | { id: string } | null) =>
  typeof v === 'string' ? v : v?.id ?? null;

// A trial without a card that ran to its end: Stripe cancelled it at or
// after trial_end (missing_payment_method: cancel), not the customer earlier,
// and it was not a repeat trial refused at the start. These are the signs on
// the subscription; a trial that was paid for and later refunded shows them
// too (paying ends the trial early and the refund cancels after it), so
// callers also ask Stripe whether it was ever paid (StripeService.neverPaid).
export const trialRanOutWithoutCard = (s: Stripe.Subscription) =>
  s.metadata?.trial_no_card === '1' &&
  s.status === 'canceled' &&
  !s.metadata?.trial_rejected &&
  !!s.trial_end &&
  !!s.canceled_at &&
  s.canceled_at >= s.trial_end;

// Set while the trial bar has just looked for a card added on the portal
// (hasPaymentMethod); cleared when the customer opens the portal.
const trialCardLookKey = (customer: string) => `trial-card-adopt:${customer}`;

@Injectable()
export class StripeService {
  private readonly _logger = new Logger(StripeService.name);
  constructor(
    private _subscriptionService: SubscriptionService,
    private _organizationService: OrganizationService,
    private _userService: UsersService,
    private _notificationService: NotificationService
  ) {}
  // While the webhook endpoint moves to a new API version, the old and the new
  // endpoint both deliver, each signing with its own secret: the signing key
  // then holds both, comma-separated, until the old endpoint is deleted.
  validateRequest(rawBody: Buffer, signature: string, endpointSecret: string): Stripe.Event {
    const secrets = (endpointSecret || '')
      .split(',')
      .map((secret) => secret.trim())
      .filter(Boolean);
    let failure: unknown = new Error('No Stripe webhook signing secret is set');
    for (const secret of secrets) {
      try {
        return stripe.webhooks.constructEvent(rawBody, signature, secret);
      } catch (err) {
        failure = err;
      }
    }
    throw failure;
  }

  async checkValidCard(
    event:
      | Stripe.CustomerSubscriptionCreatedEvent
      | Stripe.CustomerSubscriptionUpdatedEvent
  ) {
    if (event.data.object.status === 'incomplete') {
      return false;
    }

    const getOrgFromCustomer =
      await this._organizationService.getOrgByCustomerId(
        event.data.object.customer as string
      );

    if (!getOrgFromCustomer?.allowTrial) {
      return true;
    }

    const paymentMethods = await stripe.paymentMethods.list({
      customer: event.data.object.customer as string,
    });

    // find the last one created
    const latestMethod = paymentMethods.data.reduce(
      (prev, current) => {
        if (prev.created < current.created) {
          return current;
        }
        return prev;
      },
      { created: -100 } as Stripe.PaymentMethod
    );

    if (!latestMethod.id) {
      return false;
    }

    try {
      const paymentIntent = await stripe.paymentIntents.create({
        amount: currentMarket().cardCheckAmount,
        currency: currentMarket().currency,
        payment_method: latestMethod.id,
        customer: event.data.object.customer as string,
        off_session: true,
        capture_method: 'manual', // Authorize without capturing
        confirm: true, // Confirm the PaymentIntent
      });

      // requires_action is not a bad card — the issuer wants 3-D Secure, which
      // an off-session probe can never complete. The card already passed
      // on-session SCA at Checkout; if the bank asks again at invoice time,
      // the invoice.payment_action_required handler sends the customer a link.
      if (paymentIntent.status === 'requires_action') {
        await stripe.paymentIntents.cancel(paymentIntent.id);
        return true;
      }

      if (paymentIntent.status !== 'requires_capture') {
        this._logger.error(
          `Card check failed for customer ${event.data.object.customer}: payment intent ${paymentIntent.status}`
        );
        await this.endFailedTrialAttempt(
          stripe,
          event.data.object.id as string,
          latestMethod.id
        );
        return false;
      }

      await stripe.paymentIntents.cancel(paymentIntent.id as string);
      return true;
    } catch (err) {
      // Same case as requires_action above, except stripe-node reports it by
      // throwing when confirm happens off-session.
      if (
        (err as Stripe.errors.StripeError)?.code === 'authentication_required'
      ) {
        const intent = (err as Stripe.errors.StripeCardError)?.payment_intent;
        if (intent?.id) {
          try {
            await stripe.paymentIntents.cancel(intent.id);
          } catch (cancelErr) {
            /*dont do anything*/
          }
        }
        return true;
      }
      // Only a declined card ends the attempt. Anything else — a Stripe
      // outage, a rate limit, a request Stripe refused — used to detach a good
      // card and cancel the subscription, then answer 200 so Stripe never
      // retried. Thrown, the webhook answers 500 and Stripe
      // tries again.
      const stripeError = err as Stripe.errors.StripeError & {
        rawType?: string;
      };
      if (
        stripeError?.rawType !== 'card_error' &&
        stripeError?.type !== 'StripeCardError'
      ) {
        throw err;
      }
      await this.endFailedTrialAttempt(
        stripe,
        event.data.object.id as string,
        latestMethod.id
      );
      return false;
    }
  }

  // A card that failed the check ends the attempt: the subscription first,
  // then the card, each on its own. Detach ran first, in the same try as the
  // cancel, so a failed detach left a live Stripe subscription with no plan
  // behind it (silently, or as a 500 that Stripe retried with a new £1 hold).
  // Upstream ecfd943ae.
  private async endFailedTrialAttempt(
    stripe: Stripe,
    subscriptionId: string,
    paymentMethodId: string
  ) {
    let cancelError: unknown;
    try {
      await stripe.subscriptions.cancel(subscriptionId);
    } catch (err) {
      cancelError = err;
      this._logger.error(
        `Card check: cancelling subscription ${subscriptionId} failed: ${
          (err as Error)?.message || err
        }`
      );
    }
    try {
      await stripe.paymentMethods.detach(paymentMethodId);
    } catch (err) {
      this._logger.error(
        `Card check: detaching the card of subscription ${subscriptionId} failed: ${
          (err as Error)?.message || err
        }`
      );
    }
    // A subscription still live must not be answered with a 200: the webhook
    // fails and Stripe sends it again, which cancels it then.
    if (cancelError) {
      throw cancelError;
    }
  }

  createSubscription(event: Stripe.CustomerSubscriptionCreatedEvent) {
    return this.syncSubscription(event);
  }

  updateSubscription(event: Stripe.CustomerSubscriptionUpdatedEvent) {
    return this.syncSubscription(event);
  }

  // Stripe does not deliver events in order and retries failed ones later, so
  // the payload can be stale: an update queued before a cancellation would
  // bring a cancelled plan back, an older update would restore an older tier.
  // The subscription as Stripe holds it now is the only state worth writing.
  // Refund what the cancelled duplicate collected. Returns the
  // amount in pence, 0 when it was never paid, null when Stripe refused —
  // then the customer is told to contact us instead. Keyed per payment, so a
  // retried webhook cannot refund twice.
  private async refundDuplicate(
    subscriptionId: string
  ): Promise<number | null> {
    try {
      let refunded = 0;
      const invoices = await stripe.invoices.list({
        subscription: subscriptionId,
        status: 'paid',
        limit: 10,
      });
      for (const invoice of invoices.data) {
        if (!invoice.amount_paid || !invoice.id) continue;
        const payments = await stripe.invoicePayments.list({
          invoice: invoice.id,
          status: 'paid',
          limit: 10,
        });
        for (const payment of payments.data) {
          const ref = (v?: string | { id: string } | null) =>
            typeof v === 'string' ? v : v?.id;
          const paymentIntent = ref(payment.payment.payment_intent);
          const charge = ref(payment.payment.charge);
          if (!paymentIntent && !charge) continue;
          // A retry after a crash: what was refunded already counts and is
          // not refunded again (the idempotency key only lasts 24 hours).
          const earlier = (
            await stripe.refunds.list({
              ...(paymentIntent
                ? { payment_intent: paymentIntent }
                : { charge: charge! }),
              limit: 10,
            })
          ).data.filter(
            (r) => r.status !== 'failed' && r.status !== 'canceled'
          );
          if (earlier.length) {
            refunded += earlier.reduce((sum, r) => sum + r.amount, 0);
            continue;
          }
          const result = await stripe.refunds.create(
            {
              ...(paymentIntent
                ? { payment_intent: paymentIntent }
                : { charge: charge! }),
              reason: 'duplicate',
              metadata: { subscription: subscriptionId, invoice: invoice.id },
            },
            { idempotencyKey: `duplicate-refund-${payment.id}` }
          );
          refunded += result.amount;
        }
      }
      return refunded;
    } catch (err) {
      this._logger.error(
        `Refund of duplicate subscription ${subscriptionId} failed: ${
          (err as Error)?.message
        }`
      );
      return null;
    }
  }

  // What a subscription starts its organisation's one trial with: the card's
  // fingerprint and the email of the person who checked out, each null when
  // missing; null when this is not that trial. A wallet such as Link has no
  // card fingerprint, which is why trial checkouts take cards only (two
  // trials on one card, both through Link, passed the card check unseen).
  // Every trial is checked once, whatever the organisation's offer says now:
  // a checkout opened while the offer stood still carries the trial after the
  // offer ends, so the offer cannot be what skips the check.
  private async newTrial(subscription: Stripe.Subscription) {
    if (
      subscription.status !== 'trialing' ||
      subscription.metadata?.trial_checked === '1'
    ) {
      return null;
    }
    const customer = subscription.customer as string;
    const { data } = await stripe.paymentMethods.list({ customer });
    const latest = data.reduce<Stripe.PaymentMethod | undefined>(
      (prev, current) =>
        !prev || prev.created < current.created ? current : prev,
      undefined
    );
    const card = latest?.card?.fingerprint;
    const userId = subscription.metadata?.userId;
    const user = userId ? await this._userService.getUserById(userId) : null;
    return {
      subscription: subscription.id,
      customer,
      // Both are interpolated into a Stripe search query below.
      card: card && /^[A-Za-z0-9]+$/.test(card) ? card : null,
      email: trialEmailKey(user?.email),
      noCard: subscription.metadata?.trial_no_card === '1',
    };
  }

  // Another customer whose trial ran on this card or email: the mark on a
  // Stripe customer (lasting), or a reservation in Redis for the time Stripe's
  // search index lags (~20 s on the sandbox), so two trials started
  // at once cannot both pass.
  private async trialMarkUsedBefore(
    mark: 'card' | 'email',
    value: string,
    customer: string
  ) {
    const key = `trial-${mark}:${value}`;
    const reserved = await ioRedis.set(key, customer, 'EX', 86400, 'NX');
    if (reserved !== 'OK' && (await ioRedis.get(key)) !== customer) {
      return true;
    }
    return this.trialMarkedElsewhere(mark, value, customer);
  }

  private async trialMarkedElsewhere(
    mark: 'card' | 'email',
    value: string,
    customer: string
  ) {
    const { data } = await stripe.customers.search({
      query: `metadata['trial_${mark}']:'${value}'`,
      limit: 10,
    });
    return data.some((c) => c.id !== customer);
  }

  private async releaseTrialMarks(trial: {
    customer: string;
    card: string | null;
    email: string | null;
  }) {
    for (const [mark, value] of [
      ['card', trial.card],
      ['email', trial.email],
    ] as const) {
      const key = `trial-${mark}:${value}`;
      if (value && (await ioRedis.get(key)) === trial.customer) {
        await ioRedis.del(key);
      }
    }
  }

  // Cancels a trial whose card or email already had one, before anything is
  // charged, tells the organisation why and takes the trial off its next
  // checkout. Marked on the subscription first, so each step can be finished
  // by a retry.
  private async rejectRepeatTrial(
    subscription: Stripe.Subscription,
    reason: 'card' | 'email' | 'no_card'
  ) {
    if (subscription.metadata?.trial_rejected !== reason) {
      await stripe.subscriptions.update(subscription.id, {
        metadata: { trial_rejected: reason },
      });
    }
    const org = await this._organizationService.getOrgByCustomerId(
      subscription.customer as string
    );
    // Told before the offer goes: a failure in between repeats the notice on
    // the retry rather than losing it. The offer goes before the cancel: the
    // page reloads its checkout once /billing/check sees the cancel, and a
    // checkout loaded while the offer stood came with a trial again.
    if (org?.allowTrial) {
      await this._notificationService.inAppNotification(
        org.id,
        'Free trial already used',
        reason === 'card'
          ? 'This card has already been used for a Postra trial. Choose a plan to subscribe without a trial.'
          : reason === 'email'
          ? 'This email address has already been used for a Postra trial. Choose a plan to subscribe without a trial.'
          : 'We could not confirm this card for a free trial, so nothing was charged. Choose a plan to subscribe without a trial.',
        true,
        false,
        'info'
      );
      await this._organizationService.endTrialOffer(org.id);
      this._logger.warn(
        `Cancelling trial ${subscription.id} for ${subscription.customer}: ${
          reason === 'no_card'
            ? 'no card fingerprint'
            : `${reason} already had a trial`
        }`
      );
    }
    if (subscription.status !== 'canceled') {
      await stripe.subscriptions.cancel(subscription.id);
    }
  }

  // The tier and period the organisation has today, for a subscription that
  // is past_due: null when nothing is stored yet.
  private async currentTier(current: Stripe.Subscription) {
    const org = await this._organizationService.getOrgByCustomerId(
      current.customer as string
    );
    const existing = org
      ? await this._subscriptionService.getSubscription(org.id)
      : null;
    if (!existing?.subscriptionTier || !pricing[existing.subscriptionTier]) {
      return null;
    }
    return {
      billing: existing.subscriptionTier as
        | 'STANDARD'
        | 'TEAM'
        | 'PRO'
        | 'ULTIMATE',
      period: existing.period as 'MONTHLY' | 'YEARLY',
    };
  }

  // The plan a subscription pays for is the product of the price Stripe
  // charges. The metadata only says what was asked for at checkout, and it
  // can be edited in the Dashboard or by an API call with the price left
  // alone: read first, it kept a Business tier on a Starter price. It
  // stays the answer only when the price names no plan (a subscription made
  // by hand with a product of its own), and that is logged.
  private planOfSubscription(current: Stripe.Subscription): {
    billing?: 'STANDARD' | 'TEAM' | 'PRO' | 'ULTIMATE';
    period?: 'MONTHLY' | 'YEARLY';
  } {
    const meta = (current.metadata || {}) as {
      billing?: 'STANDARD' | 'TEAM' | 'PRO' | 'ULTIMATE';
      period?: 'MONTHLY' | 'YEARLY';
    };
    const price = current.items?.data?.[0]?.price;
    const product =
      price && typeof price.product === 'object' && price.product
        ? (price.product as Stripe.Product | Stripe.DeletedProduct)
        : null;
    const named =
      product && !('deleted' in product && product.deleted)
        ? (product as Stripe.Product).metadata?.tier ||
          (product as Stripe.Product).name?.toUpperCase()
        : undefined;
    const tier =
      named && named !== 'FREE' && pricing[named]
        ? (named as 'STANDARD' | 'TEAM' | 'PRO' | 'ULTIMATE')
        : undefined;
    const interval = price?.recurring?.interval;
    const pricePeriod =
      interval === 'year' ? 'YEARLY' : interval === 'month' ? 'MONTHLY' : undefined;

    if (!tier) {
      if (price) {
        this._logger.warn(
          `Subscription ${current.id}: price ${price.id} names no plan, using the metadata (${meta.billing})`
        );
      }
      return { billing: meta.billing, period: pricePeriod || meta.period };
    }
    if (meta.billing && meta.billing !== tier) {
      this._logger.warn(
        `Subscription ${current.id}: metadata says ${meta.billing}, the price is ${tier}; writing ${tier}`
      );
    }
    return { billing: tier, period: pricePeriod || meta.period };
  }

  private async syncSubscription(
    event:
      | Stripe.CustomerSubscriptionCreatedEvent
      | Stripe.CustomerSubscriptionUpdatedEvent
  ) {
    const current = await stripe.subscriptions.retrieve(event.data.object.id, {
      expand: ['items.data.price.product'],
    });
    // A retry after a rejection that failed part-way finishes it, also once
    // the subscription is cancelled.
    const rejected = current.metadata?.trial_rejected;
    if (rejected === 'card' || rejected === 'email' || rejected === 'no_card') {
      await this.rejectRepeatTrial(current, rejected);
      return { ok: true, skipped: `trial ${rejected} used before` };
    }
    if (
      current.status === 'canceled' ||
      current.status === 'incomplete_expired'
    ) {
      // customer.subscription.deleted owns the downgrade.
      return { ok: true, skipped: current.status };
    }
    // Stripe stopped charging: `unpaid` once every retry failed (when the
    // Dashboard keeps the subscription), `paused` when a trial ended without a
    // payment method. Stripe says to revoke access; both used to write the
    // full plan with nothing paid. Paying again makes the
    // subscription `active`, and that update writes the plan back.
    if (current.status === 'unpaid' || current.status === 'paused') {
      // The plan row is per customer: another live subscription keeps it, as
      // in deleteSubscription below.
      const otherLive = (
        await stripe.subscriptions.list({
          customer: current.customer as string,
          status: 'all',
          limit: 100,
        })
      ).data.some(
        (s) =>
          s.id !== current.id &&
          ['active', 'trialing', 'past_due'].includes(s.status)
      );
      if (!otherLive) {
        await this._subscriptionService.deleteSubscription(
          current.customer as string,
          current.metadata?.uniqueId
        );
      }
      return { ok: true, skipped: current.status };
    }

    const { uniqueId } = current.metadata as { uniqueId: string };
    const { billing, period } = this.planOfSubscription(current);

    // A subscription created by hand in the Stripe dashboard can carry
    // service metadata with a missing/invalid billing tier — indexing
    // pricing[billing] would 500 and Stripe would retry the event forever.
    if (!billing || !pricing[billing]) {
      return { ok: false };
    }

    // Two checkouts finished at once (two tabs, a double click past the 409
    // guard) leave two live subscriptions, both charging. The older one is
    // the customer's plan; a newer one is cancelled here (upstream 28e71678).
    if (isLiveSubscription(current)) {
      const others = (
        await stripe.subscriptions.list({
          customer: current.customer as string,
          status: 'all',
          limit: 100,
        })
      ).data.filter((s) => s.id !== current.id && isLiveSubscription(s));
      const isDuplicate = others.some(
        (s) =>
          s.created < current.created ||
          (s.created === current.created && s.id < current.id)
      );
      if (isDuplicate) {
        // Refund first, then cancel: a crash in between leaves the duplicate
        // live, so the retried webhook comes back here and finishes. The
        // other order left a cancelled subscription that a retry skips, and
        // the payment unrefunded.
        const refund = await this.refundDuplicate(current.id);
        await stripe.subscriptions.cancel(current.id);
        const org = await this._organizationService.getOrgByCustomerId(
          current.customer as string
        );
        if (org) {
          await this._notificationService.inAppNotification(
            org.id,
            'Duplicate subscription cancelled',
            refund === null
              ? `A second subscription was started while you already had one, so we cancelled it. If you were charged twice, contact us and we will refund it.`
              : refund > 0
              ? `A second subscription was started while you already had one, so we cancelled it and refunded its payment of ${formatMoney(
                  refund,
                  currentMarket().currency
                )}. The refund reaches your card in 5-10 days.`
              : `A second subscription was started while you already had one, so we cancelled it. Nothing was charged for it.`,
            true,
            false,
            'info'
          );
        }
        this._logger.warn(
          `Cancelled duplicate subscription ${current.id} for ${current.customer}`
        );
        return { ok: true, skipped: 'duplicate subscription' };
      }
    }

    const fresh = {
      ...event,
      data: { ...event.data, object: current },
    } as typeof event;

    // One free trial per card and per email:
    // a new organisation used to mean a new trial. A card or email that
    // already had one cancels this trial before anything is charged, and the
    // next checkout comes without a trial.
    const trial = await this.newTrial(current);
    if (trial) {
      for (const mark of ['card', 'email'] as const) {
        const value = trial[mark];
        if (
          value &&
          (await this.trialMarkUsedBefore(mark, value, trial.customer))
        ) {
          // Reservations this rejected trial took would block its own retry
          // and nobody else's, so they go.
          await this.releaseTrialMarks(trial);
          await this.rejectRepeatTrial(current, mark);
          return { ok: true, skipped: `trial ${mark} used before` };
        }
      }
      // Without a fingerprint the card cannot be marked, and a new email would
      // start another trial on it: no fingerprint, no trial. A trial started
      // without a card (startTrial) is kept to one per email instead, and has
      // no card to fingerprint.
      if (!trial.card && !trial.noCard) {
        await this.releaseTrialMarks(trial);
        await this.rejectRepeatTrial(current, 'no_card');
        return { ok: true, skipped: 'trial without a card fingerprint' };
      }
    }

    // A thrown error answers 500, and Stripe retries the event. A trial
    // without a card has no card to check: Stripe cancels it at the end
    // unless one is added.
    if (!trial?.noCard && !(await this.checkValidCard(fresh))) {
      // A declined card does not keep the trial reserved.
      if (trial) {
        await this.releaseTrialMarks(trial);
      }
      return { ok: false };
    }

    // Marked once the card has passed the check, so a declined card does not
    // lose its trial for good.
    if (trial) {
      if (trial.card || trial.email) {
        await stripe.customers.update(trial.customer, {
          metadata: {
            ...(trial.card ? { trial_card: trial.card } : {}),
            ...(trial.email ? { trial_email: trial.email } : {}),
          },
        });
      }
      await stripe.subscriptions.update(trial.subscription, {
        metadata: { trial_checked: '1' },
      });
    }

    // past_due is a paid plan in Stripe's retry window, not a trial: keep the
    // tier until Stripe either collects or deletes the subscription. That
    // includes the tier itself: a plan change whose proration invoice is not
    // paid yet (3-D Secure, declined card) already carries the new plan in
    // the metadata, and writing it here granted the upgrade before the money.
    const kept =
      current.status === 'past_due' ? await this.currentTier(current) : null;
    // A trial whose first charge failed is past_due with nothing paid yet. It
    // stopped being "trialing" for Stripe, and written as a paid plan it had
    // the whole tier without the trial's limits for as long as Stripe kept
    // retrying, again with the next card and address. It stays a trial here
    // until a charge goes through (the subscription turns active) or Stripe
    // gives up (deleted, unpaid).
    const unpaidTrial =
      current.status === 'past_due' &&
      !!(
        await this._organizationService.getOrgByCustomerId(
          current.customer as string
        )
      )?.isTrailing;
    return this._subscriptionService.createOrUpdateSubscription(
      current.status === 'trialing' || unpaidTrial,
      uniqueId,
      current.customer as string,
      pricing[kept?.billing || billing].channel!,
      kept?.billing || billing,
      kept?.period || period,
      current.cancel_at,
      undefined,
      undefined,
      // Invoices run from here; so does the AI allowance month.
      current.billing_cycle_anchor
        ? new Date(current.billing_cycle_anchor * 1000)
        : undefined
    );
  }

  async paymentFailed(event: Stripe.InvoicePaymentFailedEvent) {
    const customer = event.data.object.customer as string;
    const org = await this._organizationService.getOrgByCustomerId(customer);
    if (!org) {
      return { ok: true };
    }

    // Stripe Smart Retries re-attempt automatically; if they all fail Stripe
    // fires customer.subscription.deleted (handled -> downgrade). Here we alert
    // the customer so they can fix their card before it gets that far.
    await this._notificationService.inAppNotification(
      org.id,
      'Payment failed',
      `We couldn't process your latest payment. Please update your payment method at ${process.env.FRONTEND_URL}/billing to keep your subscription active.`,
      true,
      false,
      'info'
    );

    return { ok: true };
  }

  async paymentActionRequired(event: Stripe.InvoicePaymentActionRequiredEvent) {
    const customer = event.data.object.customer as string;
    const org = await this._organizationService.getOrgByCustomerId(customer);
    if (!org) {
      return { ok: true };
    }

    // The bank demanded 3-D Secure on an automatic charge, so the payment sits
    // in requires_action until the customer authenticates — Stripe won't retry
    // its way out of this one. The hosted invoice page is where they finish it.
    const url =
      event.data.object.hosted_invoice_url ||
      `${process.env.FRONTEND_URL}/billing`;
    await this._notificationService.inAppNotification(
      org.id,
      'Confirm your payment',
      `Your bank needs you to confirm your latest payment before it goes through. Please complete the verification at ${url} to keep your subscription active.`,
      true,
      false,
      'info'
    );

    return { ok: true };
  }

  // Stripe announces the end of a trial three days ahead. The reminder is
  // ours, not Stripe's: Stripe's own reminder carries the name of the shared
  // account, and it went out within seconds of a trial that was then refused.
  // Read again, not from the event: a trial cancelled, refused or ended since
  // gets no mail saying the card will be charged.
  async trialWillEnd(event: Stripe.CustomerSubscriptionTrialWillEndEvent) {
    const current = await stripe.subscriptions.retrieve(event.data.object.id, {
      expand: [
        'items.data.price.product',
        'default_payment_method',
        'customer.invoice_settings.default_payment_method',
      ],
    });
    if (
      current.status !== 'trialing' ||
      !current.trial_end ||
      current.metadata?.trial_rejected ||
      current.cancel_at_period_end ||
      current.cancel_at
    ) {
      return { ok: true, skipped: 'not a trial that will be charged' };
    }
    const customerId =
      typeof current.customer === 'string'
        ? current.customer
        : current.customer.id;
    const org = await this._organizationService.getOrgByCustomerId(customerId);
    if (!org) {
      return { ok: true, skipped: 'no organisation' };
    }

    const { billing, period } = this.planOfSubscription(current);
    const ends = new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'long',
      timeZone: currentMarket().timeZone,
    }).format(new Date(current.trial_end * 1000));
    let last4 = this.cardOfSubscription(current);
    // A card added on the portal that did not become the default
    // (adoptAttachedCard) counts: the reminder names it.
    if (!last4 && !this.hasExpandedPaymentMethod(current)) {
      last4 = await this.adoptedCardLast4(customerId, current.created);
    }

    // A trial started without a card that still has none is not charged:
    // Stripe cancels it at the end. It is told how to keep the plan.
    if (!last4 && !this.hasExpandedPaymentMethod(current)) {
      await this._notificationService.inAppNotification(
        org.id,
        `Your Postra trial ends on ${ends}`,
        `Your free trial of Postra ${planLabel(
          billing
        )} ends on ${ends}. To keep your plan, add a card in Billing: ${
          process.env.FRONTEND_URL
        }/billing. Without a card, nothing is charged: publishing stops when the trial ends, and your channels, posts and media stay saved for when you choose a plan.`,
        true,
        false,
        'info'
      );
      return { ok: true };
    }

    const amount = await this.firstChargeAfterTrial(current, customerId);
    const charged =
      amount === null
        ? last4
          ? `your card ending ${last4} will be charged`
          : 'you will be charged'
        : last4
        ? `your card ending ${last4} will be charged ${amount}`
        : `you will be charged ${amount}`;
    const yearly = period === 'YEARLY';
    const every =
      amount === null
        ? yearly
          ? 'every year'
          : 'every month'
        : yearly
        ? 'a year'
        : 'a month';

    await this._notificationService.inAppNotification(
      org.id,
      `Your Postra trial ends on ${ends}`,
      `Your free trial of Postra ${planLabel(
        billing
      )} ends on ${ends}. After that, ${charged} ${every}. Want to keep going? There is nothing to do. To cancel or change your plan, open Billing: ${
        process.env.FRONTEND_URL
      }/billing`,
      true,
      false,
      'info'
    );
    return { ok: true };
  }

  // What the first invoice after the trial asks for, from Stripe's preview
  // (a discount or tax changes it); the price itself when the preview fails.
  private async firstChargeAfterTrial(
    current: Stripe.Subscription,
    customerId: string
  ): Promise<string | null> {
    try {
      const preview = await stripe.invoices.createPreview({
        customer: customerId,
        subscription: current.id,
      });
      if (typeof preview.amount_due === 'number') {
        return formatWholeMoney(
          preview.amount_due,
          preview.currency ?? currentMarket().currency
        );
      }
    } catch (err) {
      this._logger.warn(
        `Subscription ${current.id}: no invoice preview for the trial reminder (${
          err instanceof Error ? err.message : String(err)
        })`
      );
    }
    const item = current.items?.data?.[0];
    const unit = item?.price?.unit_amount;
    return typeof unit === 'number'
      ? formatWholeMoney(
          unit * (item?.quantity || 1),
          item?.price?.currency ?? currentMarket().currency
        )
      : null;
  }

  // Whether the subscription read with its payment methods expanded has one
  // Stripe would charge: its own, the customer's default for invoices, or an
  // old default source. What missing_payment_method looks at.
  private hasExpandedPaymentMethod(current: Stripe.Subscription): boolean {
    if (current.default_payment_method || current.default_source) {
      return true;
    }
    const customer = current.customer;
    if (customer && typeof customer === 'object' && !('deleted' in customer && customer.deleted)) {
      const full = customer as Stripe.Customer;
      return !!(full.invoice_settings?.default_payment_method || full.default_source);
    }
    return false;
  }

  // The last four digits of a card that adoptAttachedCard has just made the
  // customer's default, or null when there was none to adopt.
  private async adoptedCardLast4(
    customer: string,
    since: number
  ): Promise<string | null> {
    if (!(await this.adoptAttachedCard(customer, since))) {
      return null;
    }
    const full = await stripe.customers.retrieve(customer, {
      expand: ['invoice_settings.default_payment_method'],
    });
    if (!full || full.deleted) {
      return null;
    }
    const method = (full as Stripe.Customer).invoice_settings
      ?.default_payment_method;
    return method && typeof method === 'object'
      ? method.card?.last4 || null
      : null;
  }

  // The card the trial will be charged to: the subscription's own payment
  // method, else the customer's default for invoices.
  private cardOfSubscription(current: Stripe.Subscription): string | null {
    const own = current.default_payment_method;
    if (own && typeof own === 'object' && own.card?.last4) {
      return own.card.last4;
    }
    const customer = current.customer;
    if (customer && typeof customer === 'object' && !('deleted' in customer && customer.deleted)) {
      const fallback = (customer as Stripe.Customer).invoice_settings
        ?.default_payment_method;
      if (fallback && typeof fallback === 'object' && fallback.card?.last4) {
        return fallback.card.last4;
      }
    }
    return null;
  }

  /**
   * Whether the customer has a subscription Stripe can still bill or change:
   * anything but cancelled or expired-before-paying. An `incomplete` one
   * counts, since it either becomes paid or ends in its own webhook.
   */
  async hasOpenSubscription(customer: string): Promise<boolean> {
    const { data } = await stripe.subscriptions.list({
      customer,
      status: 'all',
      limit: 100,
    });
    return data.some(
      (s) => s.status !== 'canceled' && s.status !== 'incomplete_expired'
    );
  }

  // An unpaid invoice of a cancelled subscription stays payable on Stripe's
  // invoice page: a customer could pay for a period they no longer get.
  // Void them, only for our own subscriptions (the Stripe account is shared
  // with other businesses). Never throws; one failed invoice does not stop
  // the others (upstream 79a3edcc3).
  async voidUnpaidInvoices(customer?: string | null) {
    try {
      if (!customer || !customer.startsWith('cus_')) {
        return;
      }
      const cancelled = new Set(
        (
          await stripe.subscriptions.list({
            customer,
            status: 'canceled',
            limit: 100,
          })
        ).data
          .filter((f) => f.metadata?.service === 'gitroom')
          .map((f) => f.id)
      );
      if (!cancelled.size) {
        return;
      }
      for (const status of ['open', 'uncollectible'] as const) {
        const invoices = await stripe.invoices.list({
          customer,
          status,
          limit: 100,
        });
        for (const invoice of invoices.data) {
          const subscription =
            invoice.parent?.subscription_details?.subscription;
          const subscriptionId =
            typeof subscription === 'string' ? subscription : subscription?.id;
          if (!subscriptionId || !cancelled.has(subscriptionId) || !invoice.id) {
            continue;
          }
          try {
            await stripe.invoices.voidInvoice(invoice.id);
          } catch (err) {
            this._logger.error(
              `Voiding unpaid invoice ${invoice.id} of ${customer} failed: ${
                (err as Error)?.message || err
              }`
            );
          }
        }
      }
    } catch (err) {
      this._logger.error(
        `Voiding unpaid invoices of ${customer} failed: ${
          (err as Error)?.message || err
        }`
      );
    }
  }

  async deleteSubscription(event: Stripe.CustomerSubscriptionDeletedEvent) {
    const customer = event.data.object.customer as string;
    // Every way a subscription ends (Stripe's retries running out, a cancel
    // here, an account deletion) comes through this event.
    await this.voidUnpaidInvoices(customer);
    // The plan row is per customer, not per Stripe subscription. If the
    // customer already bought again, this deletion is for the old one.
    const stillLive = (
      await stripe.subscriptions.list({ customer, status: 'all', limit: 100 })
    ).data.some(
      (f) =>
        f.id !== event.data.object.id &&
        ['active', 'trialing', 'past_due'].includes(f.status)
    );
    if (stillLive) {
      return { ok: true, skipped: 'customer has another live subscription' };
    }

    const ended = await this._subscriptionService.deleteSubscription(
      customer,
      event.data.object.metadata?.uniqueId
    );
    if (ended) {
      await this.trialEnded(event.data.object);
    }
    return { ok: true };
  }

  // A trial without a card that reached its end is cancelled by Stripe
  // (missing_payment_method), with the same cancellation reason as any
  // cancel: it is told by ending at trial_end. One notice and mail per
  // trial, a redelivered event included. A trial cancelled earlier or
  // refused as a repeat says nothing here.
  private async trialEnded(subscription: Stripe.Subscription) {
    const meta = subscription.metadata || {};
    if (
      meta.trial_no_card !== '1' ||
      meta.trial_rejected ||
      !subscription.trial_end ||
      !subscription.canceled_at ||
      subscription.canceled_at < subscription.trial_end ||
      subscription.canceled_at > subscription.trial_end + 86400
    ) {
      return;
    }
    // A trial paid for and then refunded ended with a payment, not without a
    // card: its customer was told the subscription ended, and "Your free
    // trial has ended, add a card" was wrong (found on production 27 Nov).
    if (!(await this.neverPaid(subscription.id))) {
      return;
    }
    if (
      (await ioRedis.set(
        `trial-ended:${subscription.id}`,
        '1',
        'EX',
        30 * 86400,
        'NX'
      )) !== 'OK'
    ) {
      return;
    }
    const mark = `trial-ended:${subscription.id}`;
    try {
      const org = await this._organizationService.getOrgByCustomerId(
        subscription.customer as string
      );
      if (!org) {
        return;
      }
      await this.sendTrialEnded(org.id, subscription);
    } catch (err) {
      // Not sent: the mark goes, so Stripe's retry of the event sends it.
      await ioRedis.del(mark);
      throw err;
    }
  }

  private async sendTrialEnded(orgId: string, subscription: Stripe.Subscription) {
    const { billing } = this.planOfSubscription(subscription);
    await this._notificationService.inAppNotification(
      orgId,
      'Your free trial has ended',
      `Your free trial of Postra ${planLabel(
        billing
      )} has ended. Your channels, posts and media are saved. Choose a plan and add a card to carry on: ${
        process.env.FRONTEND_URL
      }/billing`,
      true,
      false,
      'info'
    );
  }

  // A chargeback, or a refund of the whole payment, takes back the money a
  // subscription was paid with, and the plan used to stay: the organisation
  // kept the tier for free until the period ran out, then renewed on the same
  // card. The subscription that payment paid for ends at once, as a cancel
  // does. Only that one: a refund of a cancelled duplicate, a partial refund,
  // the released £1 card check, a charge of another business on this shared
  // account, or one that paid no subscription change nothing.
  async paymentReversed(
    event: Stripe.ChargeDisputeCreatedEvent | Stripe.ChargeRefundedEvent
  ) {
    const ref = (v?: string | { id: string } | null) =>
      typeof v === 'string' ? v : v?.id;
    const reason = event.type === 'charge.dispute.created' ? 'dispute' : 'refund';

    let charge: Stripe.Charge;
    if (event.type === 'charge.dispute.created') {
      const chargeId = ref(event.data.object.charge);
      if (!chargeId) {
        return { ok: true, skipped: 'dispute without a charge' };
      }
      charge = await stripe.charges.retrieve(chargeId);
    } else {
      charge = event.data.object;
      if (!charge.refunded) {
        this._logger.log(
          `Partial refund of ${charge.id} (${charge.amount_refunded} of ${charge.amount}): plan unchanged`
        );
        return { ok: true, skipped: 'partial refund' };
      }
    }

    const customer = ref(charge.customer);
    const paymentIntent = ref(charge.payment_intent);
    if (!customer || !paymentIntent) {
      return { ok: true, skipped: 'no customer or payment intent' };
    }
    const org = await this._organizationService.getOrgByCustomerId(customer);
    if (!org) {
      return { ok: true, skipped: 'not a Postra customer' };
    }

    if (reason === 'refund') {
      // refundDuplicate gives back the payment of a second subscription it
      // cancels; the customer's plan is the other one and stays.
      const refunds = await stripe.refunds.list({
        charge: charge.id,
        limit: 10,
      });
      if (
        refunds.data.length &&
        refunds.data.every((r) => r.reason === 'duplicate')
      ) {
        return { ok: true, skipped: 'refund of a duplicate subscription' };
      }
    }

    const payments = await stripe.invoicePayments.list({
      payment: { type: 'payment_intent', payment_intent: paymentIntent },
      limit: 10,
    });
    const subscriptionIds = new Set<string>();
    for (const payment of payments.data) {
      const invoiceId = ref(payment.invoice as string | { id: string } | null);
      if (!invoiceId) continue;
      const invoice = await stripe.invoices.retrieve(invoiceId);
      const subscriptionId = ref(
        invoice.parent?.subscription_details?.subscription
      );
      if (subscriptionId) subscriptionIds.add(subscriptionId);
    }
    if (!subscriptionIds.size) {
      return { ok: true, skipped: 'payment of no subscription' };
    }

    const ended: string[] = [];
    for (const subscriptionId of subscriptionIds) {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      if (
        subscription.metadata?.service !== 'gitroom' ||
        !isLiveSubscription(subscription)
      ) {
        continue;
      }
      await this.releaseSchedule(subscription);
      await stripe.subscriptions.cancel(subscription.id);
      ended.push(subscription.id);
      this._logger.warn(
        `Subscription ${subscription.id} of ${customer} (org ${org.id}) cancelled: ${reason} of charge ${charge.id}`
      );
      const otherLive = (
        await stripe.subscriptions.list({ customer, status: 'all', limit: 100 })
      ).data.some(
        (s) =>
          s.id !== subscription.id &&
          ['active', 'trialing', 'past_due'].includes(s.status)
      );
      if (!otherLive) {
        // Audited there (`subscription.delete`); a comp given since is kept.
        await this._subscriptionService.deleteSubscription(
          customer,
          subscription.metadata?.uniqueId
        );
      }
    }
    if (!ended.length) {
      return { ok: true, skipped: 'subscription already ended' };
    }
    await this.voidUnpaidInvoices(customer);
    await this._notificationService.inAppNotification(
      org.id,
      'Subscription ended',
      reason === 'dispute'
        ? `Your bank opened a dispute on your latest payment, so your subscription has ended. If this was a mistake, contact us at hello@postra.co.uk.`
        : `Your latest payment was refunded in full, so your subscription has ended. You can subscribe again at any time from ${process.env.FRONTEND_URL}/billing.`,
      true,
      false,
      'info'
    );
    return { ok: true, ended };
  }

  // Billing history: the organisation's invoices, newest first. No Stripe
  // customer (a comp or lifetime plan) = nothing to list.
  async getInvoices(organizationId: string): Promise<PaymentInvoice[]> {
    const customer = await this.getCustomerByOrganizationId(organizationId);
    if (!customer || !customer.startsWith('cus_')) {
      return [];
    }
    const invoices = await stripe.invoices.list({ customer, limit: 100 });
    return invoiceRows(invoices.data);
  }

  async createOrGetCustomer(organization: Organization) {
    if (organization.paymentId && (await this.customerExists(organization))) {
      // Customers made before the footer existed get it on their next checkout.
      await stripe.customers.update(organization.paymentId, {
        invoice_settings: postraInvoiceSettings(),
      });
      return organization.paymentId;
    }

    const users = await this._organizationService.getTeam(organization.id);
    // Invoices go to this address: the owner's, not whichever member the
    // team query happened to list first (an owner can hand the organisation
    // over, so that is often the former owner).
    const billingUser =
      users.users.find((u) => u.role === 'SUPERADMIN' && !u.disabled) ??
      users.users[0];
    // Two checkouts at once (the plan switched while the first one loads, two
    // tabs) each created a customer and the last write won: the other could
    // still pay, and its webhook found no organisation. The
    // idempotency key has Stripe answer both with one customer — keyed on the
    // id this checkout replaces, so a dead customer still gets a new one — and
    // the id is written only over the one this checkout saw.
    const seen = organization.paymentId ?? null;
    const customer = await stripe.customers.create(
      {
        email:
          billingUser.user.email.indexOf('@') > -1
            ? billingUser.user.email
            : `${billingUser.user.email}@postra.co.uk`,
        name: organization.name,
        invoice_settings: postraInvoiceSettings(),
      },
      { idempotencyKey: `customer-${organization.id}-${seen ?? 'none'}` }
    );
    if (
      await this._subscriptionService.assignCustomerId(
        organization.id,
        seen,
        customer.id
      )
    ) {
      return customer.id;
    }

    const stored = await this._subscriptionService.getPaymentId(
      organization.id
    );
    if (!stored || stored === customer.id) {
      return customer.id;
    }
    // Another checkout stored its customer first; this one would be an orphan.
    await stripe.customers.del(customer.id).catch((): undefined => undefined);
    return stored;
  }

  /**
   * Is the customer we stored still in this Stripe account?
   *
   * Asked before checkout, because a stored id Stripe has forgotten would make
   * every later call fail the same way and leave the org unable to pay at all.
   * Only a definitive "no such customer" answers false — a network blip or any
   * other Stripe failure is re-thrown, so a hiccup never creates a duplicate
   * customer.
   */
  private async customerExists(organization: Organization) {
    try {
      const customer = await stripe.customers.retrieve(organization.paymentId!);
      if (!customer.deleted) {
        return true;
      }
    } catch (err) {
      if (!isMissingCustomerError(err)) {
        throw err;
      }
    }

    this._logger.warn(
      `[stripe] organization ${organization.id} points at customer ${organization.paymentId}, which Stripe no longer has - creating a new one`
    );
    return false;
  }

  // Resolve the Stripe product for a plan tier. Matched by metadata.tier first
  // so the product's display name can be a customer-facing label (e.g. "Postra
  // Starter") without breaking the STANDARD/PRO/ULTIMATE lookup; falls back to
  // the legacy name === tier match for products that predate the metadata tag.
  // New products are created carrying metadata.tier so they stay renameable.
  private async findOrCreateProduct(billing: string) {
    const allProducts = await stripe.products.list({
      active: true,
      limit: 100,
    });

    const existing =
      allProducts.data.find((p) => p.metadata?.tier === billing) ||
      allProducts.data.find(
        (p) => p.name.toUpperCase() === billing.toUpperCase()
      );
    // A product from before tax was collected has no code, and Stripe would
    // tax it as whatever the account's default is.
    if (
      existing &&
      collectsTax(currentMarket()) &&
      idOf(existing.tax_code) !== PLAN_TAX_CODE
    ) {
      return stripe.products.update(existing.id, { tax_code: PLAN_TAX_CODE });
    }

    return (
      existing ||
      (await stripe.products.create({
        active: true,
        name: billing,
        metadata: { tier: billing },
        ...(collectsTax(currentMarket()) ? { tax_code: PLAN_TAX_CODE } : {}),
      }))
    );
  }

  async prorate(organizationId: string, body: BillingSubscribeDto) {
    const org = await this._organizationService.getOrgById(organizationId);
    const customer = await this.createOrGetCustomer(org!);
    const currentUserSubscription = {
      data: (
        await stripe.subscriptions.list({
          customer,
          status: 'all',
          limit: 100,
        })
      ).data.filter((f) => f.status === 'active' || f.status === 'trialing'),
    };

    const findPrice = await this.planPrice(
      body,
      buyerOf(currentUserSubscription.data[0])
    );

    // A trial without a card has no invoice to preview: Stripe refuses one
    // ("will cancel at the end of the trial instead of generating an
    // invoice"). A change during it costs nothing today and renews when the
    // trial ends.
    const trial = currentUserSubscription.data.find(
      (f) => f.status === 'trialing'
    );
    if (trial?.trial_end && !(await this.hasPaymentMethod(trial))) {
      return {
        price: 0,
        renewsOn: new Date(trial.trial_end * 1000).toISOString(),
        renewalPrice: (findPrice?.unit_amount ?? 0) / 100,
        scheduled: false,
        // The renewal happens only with a card: the confirmation says so.
        trialNoCard: true,
      };
    }

    // Preview exactly what subscribe() does — same price, always_invoice, the
    // billing cycle left where it is — so "Pay today" is the amount charged.
    // This used to ask for billing_cycle_anchor 'now' together with a
    // proration_date, which Stripe rejects outright; the error was swallowed and
    // every upgrade quoted £0.
    try {
      const price = await stripe.invoices.createPreview({
        customer,
        subscription: currentUserSubscription?.data?.[0]?.id,
        subscription_details: {
          proration_behavior: 'always_invoice',
          items: [
            {
              id: currentUserSubscription?.data?.[0]?.items?.data?.[0]?.id,
              price: findPrice?.id!,
              quantity: 1,
            },
          ],
        },
      });

      // The confirmation before changing plan says what renews when, at
      // what price.
      const live = currentUserSubscription?.data?.[0];
      const periodEnd = live?.items?.data?.[0]?.current_period_end;
      const scheduled = waitsForRenewal(
        live,
        (await this._subscriptionService.getSubscription(organizationId))
          ?.subscriptionTier,
        body.billing
      );
      // A lower plan starts at the current period's end, nothing today.
      // Otherwise the invoice's line for the new price says when it renews:
      // from monthly to yearly Stripe starts a new cycle today.
      const newCycleEnd = Math.max(
        0,
        ...(price?.lines?.data ?? [])
          .filter((l) => l.pricing?.price_details?.price === findPrice?.id)
          .map((l) => l.period?.end ?? 0)
      );
      const renewsAt = scheduled ? periodEnd : newCycleEnd || periodEnd;
      return {
        price:
          !scheduled && price?.amount_remaining
            ? price.amount_remaining / 100
            : 0,
        renewsOn: renewsAt ? new Date(renewsAt * 1000).toISOString() : null,
        renewalPrice: (findPrice?.unit_amount ?? 0) / 100,
        scheduled,
      };
    } catch (err) {
      this._logger.error(
        `[prorate] preview failed org=${organizationId}: ${
          (err as Error)?.message ?? err
        }`
      );
      return { price: 0 };
    }
  }

  /**
   * Every subscription Stripe holds for this customer — or none, when Stripe
   * no longer has the customer at all.
   *
   * One place, because three callers ask the same question and all three used
   * to answer it with a 500: the poll after checkout, cancelling a plan, and
   * deleting an account.
   */
  private async listSubscriptions(
    customer: string,
    organizationId: string
  ): Promise<Stripe.Subscription[]> {
    try {
      return (
        await stripe.subscriptions.list({
          customer,
          status: 'all',
          limit: 100,
        })
      ).data;
    } catch (err) {
      if (isMissingCustomerError(err)) {
        this._logger.warn(
          `[stripe] organization ${organizationId} points at customer ${customer}, which Stripe no longer has - reading it as no subscriptions`
        );
        return [];
      }
      throw err;
    }
  }

  async getCustomerSubscriptions(
    organizationId: string
  ): Promise<{ data: Stripe.Subscription[] }> {
    const org = (await this._organizationService.getOrgById(organizationId))!;
    const customer = org.paymentId;
    // No customer means no subscriptions. Passing an empty one to Stripe asks
    // for every subscription in the account instead.
    if (!customer) {
      return { data: [] };
    }

    return { data: await this.listSubscriptions(customer, organizationId) };
  }

  private async scheduleDowngrade(
    sub: Stripe.Subscription,
    price: Stripe.Price,
    metadata: Record<string, string>,
    body: BillingSubscribeDto
  ) {
    const item = sub.items.data[0];
    // Cancelled, then bought lower: it renews after all, on the lower plan.
    // (A schedule owns cancelling once attached, so this goes first.)
    if (sub.cancel_at_period_end) {
      await stripe.subscriptions.update(sub.id, {
        cancel_at_period_end: false,
      });
    }
    const scheduleId =
      scheduleOf(sub) ??
      (await stripe.subscriptionSchedules.create({ from_subscription: sub.id }))
        .id;
    const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId);
    await stripe.subscriptionSchedules.update(scheduleId, {
      end_behavior: 'release',
      phases: [
        {
          items: [{ price: item.price.id, quantity: item.quantity ?? 1 }],
          start_date:
            schedule.current_phase?.start_date ?? schedule.phases[0].start_date,
          end_date: item.current_period_end,
          metadata: sub.metadata,
          proration_behavior: 'none',
        },
        {
          items: [{ price: price.id, quantity: 1 }],
          duration: {
            interval: price.recurring?.interval === 'year' ? 'year' : 'month',
            interval_count: 1,
          },
          // The webhook reads the plan from here when the phase starts.
          metadata,
          proration_behavior: 'none',
        },
      ],
    });

    return {
      id: metadata.id,
      scheduled: {
        billing: body.billing,
        period: body.period,
        on: new Date(item.current_period_end * 1000).toISOString(),
      },
    };
  }

  // Lets go of a waiting downgrade; the subscription carries on as it is.
  private async releaseSchedule(sub?: Stripe.Subscription) {
    const scheduleId = sub && scheduleOf(sub);
    if (scheduleId) {
      await stripe.subscriptionSchedules.release(scheduleId);
    }
  }

  // The lower plan waiting for the renewal, for the Billing page.
  async pendingChange(organizationId: string) {
    const sub = (await this.getCustomerSubscriptions(organizationId)).data.find(
      (s) => isLiveSubscription(s) && scheduleOf(s)
    );
    if (!sub) {
      return {};
    }
    const schedule = await stripe.subscriptionSchedules.retrieve(
      scheduleOf(sub)!
    );
    // After the phase running now, by Stripe's clock (a test clock runs
    // ahead of ours). Once the lower plan runs, nothing is pending.
    const from =
      schedule.current_phase?.end_date ?? Math.floor(Date.now() / 1000);
    const next = schedule.phases.find(
      (p) => p.start_date >= from && p.metadata?.billing
    );
    if (!next) {
      return {};
    }
    return {
      billing: next.metadata!.billing,
      period: next.metadata!.period,
      on: new Date(next.start_date * 1000).toISOString(),
    };
  }

  // Whether cancelling now would end the plan at once (setToCancel): the
  // question before a cancellation says so.
  async cancelEndsNow(organizationId: string) {
    const org = await this._organizationService.getOrgById(organizationId);
    if (!org?.paymentId) {
      return { endsNow: false };
    }
    const { data } = await stripe.subscriptions.list({
      customer: org.paymentId,
      status: 'all',
      limit: 100,
      expand: ['data.latest_invoice'],
    });
    const sub = data.find(isLiveSubscription);
    return { endsNow: !!sub && paymentFailed(sub) };
  }

  // `cancel` is what the caller wants: true to cancel, false to re-activate.
  // Without it the call toggled, so a second "cancel" (a stale second tab, a
  // second admin, a repeated press) re-activated the subscription and it
  // renewed (upstream #2428). A request that is already satisfied changes
  // nothing and says so (`unchanged`). Left out, it toggles as before: pages
  // loaded before this deploy send no intent.
  async setToCancel(organizationId: string, cancel?: boolean) {
    const id = makeId(10);
    const org = await this._organizationService.getOrgById(organizationId);
    const customer = await this.createOrGetCustomer(org!);
    const currentUserSubscription = {
      data: (
        await stripe.subscriptions.list({
          customer,
          status: 'all',
          limit: 100,
          expand: ['data.latest_invoice'],
        })
      ).data.filter(isLiveSubscription),
    };

    const sub = currentUserSubscription.data[0];
    if (!sub) {
      throw new HttpException(
        'There is no active subscription to cancel.',
        400
      );
    }
    // Every live subscription follows: with a duplicate left over, cancelling
    // only the first kept the other one charging (upstream 28e71678).
    const all = currentUserSubscription.data;

    // Every live subscription counts: with a duplicate, or after a cancel
    // that failed half-way, one can be set to cancel and another not. Such a
    // state is never "unchanged"; the request brings all of them to what it
    // asks for.
    const cancelling = all.filter((s) => s.cancel_at_period_end);
    if (cancel === true && cancelling.length === all.length) {
      return {
        id,
        cancel_at: sub.cancel_at ? new Date(sub.cancel_at * 1000) : undefined,
        unchanged: true,
      };
    }
    if (cancel === false && !cancelling.length) {
      return { id, cancel_at: undefined, unchanged: true };
    }

    // Un-cancelling: just remove the cancel. Without an intent the first
    // subscription decides, as before.
    if (cancel === false || (cancel === undefined && sub.cancel_at_period_end)) {
      let cancel_at: number | null = null;
      for (const s of all) {
        const updated = await stripe.subscriptions.update(s.id, {
          cancel_at_period_end: false,
          metadata: { service: 'gitroom', id },
        });
        cancel_at = cancel_at || updated.cancel_at;
      }

      await this._subscriptionService.setCancelAt(organizationId, null);

      return {
        id,
        cancel_at: cancel_at ? new Date(cancel_at * 1000) : undefined,
      };
    }

    // Cancelling replaces a downgrade waiting for the renewal; a schedule
    // would not let the subscription cancel at the period end anyway.
    for (const s of all) {
      await this.releaseSchedule(s);
    }

    if (paymentFailed(sub)) {
      // Payment already failed — cancel immediately and delete subscription
      for (const s of all) {
        await stripe.subscriptions.cancel(s.id);
      }
      await this._subscriptionService.deleteSubscription(customer);
      await this.voidUnpaidInvoices(customer);

      return {
        id,
        cancel_at: new Date(),
        // Ended now, not at the period end: the confirmation says so.
        immediate: true,
      };
    }

    // Payment succeeded — cancel at end of billing period
    let cancel_at: number | null = null;
    for (const s of all) {
      const updated = await stripe.subscriptions.update(s.id, {
        cancel_at_period_end: true,
        metadata: { service: 'gitroom', id },
      });
      cancel_at = cancel_at || updated.cancel_at;
    }

    const cancelAt = cancel_at ? new Date(cancel_at * 1000) : null;
    await this._subscriptionService.setCancelAt(organizationId, cancelAt);

    return {
      id,
      cancel_at: cancelAt ?? undefined,
    };
  }

  // Invoices and receipts go to the customer's email. When the owner hands
  // the organisation over, they follow the new owner;
  // they kept going to the former owner, who may leave the team. Never fails
  // the hand-over itself: it is done by the time this runs.
  async followNewOwner(organizationId: string) {
    const customer = await this.getCustomerByOrganizationId(organizationId);
    if (!customer || !customer.startsWith('cus_')) {
      return;
    }
    const team = await this._organizationService.getTeam(organizationId);
    const owner = team?.users.find(
      (u) => u.role === 'SUPERADMIN' && !u.disabled
    );
    if (!owner || owner.user.email.indexOf('@') === -1) {
      return;
    }
    try {
      await stripe.customers.update(customer, { email: owner.user.email });
    } catch (err) {
      if (isMissingCustomerError(err)) {
        return;
      }
      this._logger.warn(
        `[stripe] organization ${organizationId}: could not move the billing email to the new owner: ${
          err instanceof Error ? err.message : err
        }`
      );
    }
  }

  async getCustomerByOrganizationId(organizationId: string) {
    const org = (await this._organizationService.getOrgById(organizationId))!;
    return org.paymentId;
  }

  // The portal is Stripe's page and carries the name of the Stripe account,
  // which is the company's, not the product's. Postra's sessions use a portal
  // configuration of their own whose headline says how the two relate; it has
  // what the account's default has (cards, invoices, billing details; plans
  // are changed and cancelled in the app). Found by its metadata, made once
  // if missing. If Stripe refuses, the portal opens with the default.
  private portalConfigurationId?: string;
  private async portalConfiguration(): Promise<string | undefined> {
    if (this.portalConfigurationId) {
      return this.portalConfigurationId;
    }
    try {
      const { data } = await stripe.billingPortal.configurations.list({
        active: true,
        limit: 100,
      });
      const found = data.find(
        (c) =>
          c.metadata?.service === 'gitroom' &&
          c.business_profile?.headline === PORTAL_HEADLINE
      );
      const configuration =
        found ||
        (await stripe.billingPortal.configurations.create(
          {
            business_profile: { headline: PORTAL_HEADLINE },
            features: {
              customer_update: {
                enabled: true,
                allowed_updates: [
                  'name',
                  'email',
                  'address',
                  'phone',
                  // A business adds its VAT number here (taxIdChecked).
                  ...(sellsNet(currentMarket()) ? ['tax_id' as const] : []),
                ],
              },
              invoice_history: { enabled: true },
              payment_method_update: { enabled: true },
              subscription_cancel: { enabled: false },
              subscription_update: { enabled: false },
            },
            metadata: { service: 'gitroom' },
          },
          // Two servers asking at once make one configuration.
          { idempotencyKey: `portal-configuration:${PORTAL_HEADLINE}` }
        ));
      this.portalConfigurationId = configuration.id;
      return configuration.id;
    } catch (err) {
      this._logger.warn(
        `Portal configuration not available, using the default: ${
          (err as Error)?.message
        }`
      );
      return undefined;
    }
  }

  // `card` opens the portal on its "add a payment method" page: how a trial
  // without a card gets one (docs "Customer portal deep links"; the card
  // becomes the customer's default for invoices). `card-now` comes back to
  // "End the trial now" to confirm the payment.
  async createBillingPortalLink(
    customer: string,
    flow?: 'card' | 'card-now'
  ): Promise<Stripe.Response<Stripe.BillingPortal.Session>> {
    const configuration = await this.portalConfiguration();
    // The customer is on the way to add or change a card: the trial bar
    // looks for it on their return, not up to 30 seconds later.
    await ioRedis.del(trialCardLookKey(customer)).catch((): null => null);
    return stripe.billingPortal.sessions.create({
      customer,
      ...(configuration ? { configuration } : {}),
      return_url: process.env['FRONTEND_URL'] + '/billing',
      ...(flow
        ? {
            flow_data: {
              type: 'payment_method_update' as const,
              after_completion: {
                type: 'redirect' as const,
                redirect: {
                  return_url:
                    process.env['FRONTEND_URL'] +
                    (flow === 'card-now'
                      ? '/billing?finishTrial=true'
                      : '/billing?card=added'),
                },
              },
            },
          }
        : {}),
    });
  }

  /**
   * Find an active promotion code with autoapply: true metadata
   * Only returns codes that are active and not expired
   * Returns the promotion code string (not the ID) for frontend auto-apply
   */
  private async findAutoApplyPromotionCode(): Promise<string | null> {
    try {
      const promotionCodes = await stripe.promotionCodes.list({
        active: true,
        limit: 100,
      });

      const now = Math.floor(Date.now() / 1000);

      for (const promoCode of promotionCodes.data) {
        const coupon =
          typeof promoCode.promotion.coupon === 'string'
            ? null
            : promoCode.promotion.coupon;

        // Check if it has autoapply metadata set to true (check both promo and coupon metadata)
        const autoApply = Object.assign(
          {},
          promoCode.metadata,
          coupon?.metadata
        )?.autoapply;
        if (autoApply !== 'true') continue;

        // Check if the promotion code has expired
        if (promoCode.expires_at && promoCode.expires_at < now) continue;

        // Check if the coupon has expired (redeem_by)
        if (coupon?.redeem_by && coupon.redeem_by < now) continue;

        // Check if max redemptions reached
        if (
          promoCode.max_redemptions &&
          promoCode.times_redeemed >= promoCode.max_redemptions
        )
          continue;

        // Found a valid auto-apply promotion code - return the code string for frontend
        return promoCode.code;
      }

      return null;
    } catch (err) {
      this._logger.error(
        `Error finding auto-apply promotion code: ${
          (err as Error)?.message ?? err
        }`
      );
      return null;
    }
  }

  private async createEmbeddedCheckout(
    uniqueId: string,
    customer: string,
    body: TrackedSubscribe,
    price: string,
    userId: string,
    buyer: Buyer
  ) {
    const user = await this._userService.getUserById(userId);

    try {
      await stripe.customers.update(customer, {
        email:
          user.email.indexOf('@') > -1
            ? user.email
            : `${user.email}@postra.co.uk`,
        ...(body.dub
          ? {
              metadata: {
                dubCustomerExternalId: userId,
                dubClickId: body.dub,
              },
            }
          : {}),
      });
    } catch (err) {}

    // Check for auto-apply promotion code (only for monthly plans)
    let autoApplyPromoCode: string | null = null;
    if (body.period === 'MONTHLY') {
      autoApplyPromoCode = await this.findAutoApplyPromotionCode();
    }

    const isUtm = body.utm ? `&utm_source=${encodeURIComponent(body.utm)}` : '';
    const { client_secret } = await stripe.checkout.sessions.create({
      ui_mode: 'elements',
      customer,
      return_url:
        process.env['FRONTEND_URL'] +
        `/launches?onboarding=true&check=${uniqueId}${isUtm}`,
      mode: 'subscription',
      subscription_data: {
        metadata: {
          service: 'gitroom',
          ...body,
          userId,
          uniqueId,
        },
      },
      ...(body.datafast_session_id && body.datafast_visitor_id
        ? {
            metadata: {
              datafast_visitor_id: body.datafast_visitor_id,
              datafast_session_id: body.datafast_session_id,
            },
          }
        : {}),
      allow_promotion_codes: body.period === 'MONTHLY',
      ...checkoutTax(buyer),
      line_items: [
        {
          price,
          quantity: 1,
        },
      ],
    });

    // Return auto-apply promo code for frontend to apply. A checkout pays at
    // once: the trial starts without one (startTrial), so `trial` is false.
    return {
      client_secret,
      trial: false,
      ...(autoApplyPromoCode ? { auto_apply_coupon: autoApplyPromoCode } : {}),
    };
  }

  private async createCheckoutSession(
    uniqueId: string,
    customer: string,
    body: TrackedSubscribe,
    price: string,
    userId: string,
    buyer: Buyer
  ) {
    const isUtm = body.utm ? `&utm_source=${encodeURIComponent(body.utm)}` : '';

    if (body.dub) {
      await stripe.customers.update(customer, {
        metadata: {
          dubCustomerExternalId: userId,
          dubClickId: body.dub,
        },
      });
    }

    const { url } = await stripe.checkout.sessions.create({
      customer,
      cancel_url: process.env['FRONTEND_URL'] + `/billing?cancel=true${isUtm}`,
      success_url:
        process.env['FRONTEND_URL'] +
        `/launches?onboarding=true&check=${uniqueId}${isUtm}`,
      mode: 'subscription',
      subscription_data: {
        metadata: {
          service: 'gitroom',
          ...body,
          userId,
          uniqueId,
        },
      },
      allow_promotion_codes: body.period === 'MONTHLY',
      ...checkoutTax(buyer),
      line_items: [
        {
          price,
          quantity: 1,
        },
      ],
    });

    return { url };
  }

  // What ending the trial now would charge, from Stripe's invoice preview:
  // the price list is wrong for an older price or a discount.
  async finishTrialPreview(paymentId: string) {
    const trialing = (
      await stripe.subscriptions.list({ customer: paymentId, limit: 100 })
    ).data.find((f) => f.status === 'trialing');
    if (!trialing) {
      return null;
    }
    // Without a card Stripe has no invoice to preview (it would cancel the
    // trial): the dialog asks for a card first, and shows the plan's price.
    if (!(await this.hasPaymentMethod(trialing, 'always'))) {
      const price = trialing.items?.data?.[0]?.price;
      return {
        amount: price?.unit_amount ?? null,
        currency: price?.currency ?? currentMarket().currency,
        tier: trialing.metadata?.billing || null,
        period: trialing.metadata?.period || null,
        hasCard: false,
      };
    }
    const preview = await stripe.invoices.createPreview({
      customer: paymentId,
      subscription: trialing.id,
      subscription_details: { trial_end: 'now' },
    });
    return {
      amount: preview.amount_due,
      currency: preview.currency,
      tier: trialing.metadata?.billing || null,
      period: trialing.metadata?.period || null,
      // A trial without a card is asked for one before anything else.
      hasCard: await this.hasPaymentMethod(trialing),
    };
  }

  // The trial bar: when the trial ends, and whether a card will keep the plan.
  // Null without a trial.
  // Whether this customer's trial without a card ran to its end (not one
  // cancelled earlier): the Android app, which sells no plans, says so
  // instead of showing an empty workspace.
  async trialRanOut(paymentId: string): Promise<boolean> {
    const canceled = await stripe.subscriptions.list({
      customer: paymentId,
      status: 'canceled',
      limit: 100,
    });
    return this.anyRanOut(canceled.data);
  }

  // Whether no invoice of this subscription was ever paid with money: a
  // trial that ran out without a card has none; one paid for has.
  private async neverPaid(subscriptionId: string): Promise<boolean> {
    const paid = await stripe.invoices.list({
      subscription: subscriptionId,
      status: 'paid',
      limit: 10,
    });
    return !paid.data.some((invoice) => (invoice.amount_paid ?? 0) > 0);
  }

  private async anyRanOut(subscriptions: Stripe.Subscription[]) {
    for (const s of subscriptions.filter(trialRanOutWithoutCard)) {
      if (await this.neverPaid(s.id)) return true;
    }
    return false;
  }

  async trialStatus(
    paymentId: string
  ): Promise<{ endsAt: number; hasCard: boolean; cancelled: boolean } | null> {
    const trialing = (
      await stripe.subscriptions.list({
        customer: paymentId,
        limit: 100,
        // The trial bar asks on every page; with the customer in the same
        // answer, whether a card is on file needs no second request (the
        // two in a row took ~320 of ~440 ms, traces 27 Nov 2026).
        expand: ['data.customer'],
      })
    ).data.find((f) => f.status === 'trialing');
    if (!trialing?.trial_end) {
      return null;
    }
    return {
      endsAt: trialing.trial_end * 1000,
      hasCard: await this.hasPaymentMethod(trialing, 'throttled'),
      // Cancelled from Billing: the plan ends with the trial, card or not.
      cancelled: !!(trialing.cancel_at_period_end || trialing.cancel_at),
    };
  }

  async finishTrial(
    paymentId: string
  ): Promise<{ finish: boolean; reason?: string; url?: string }> {
    const trialing = (
      await stripe.subscriptions.list({ customer: paymentId, limit: 100 })
    ).data.find((f) => f.status === 'trialing');
    if (!trialing) {
      return { finish: false, reason: 'no-trial' };
    }
    // The customer cancelled the trial: ending it now would charge a month
    // of a plan that then ends anyway. The plan has to be turned back on
    // first (Billing, "Reactivate").
    if (trialing.cancel_at_period_end || trialing.cancel_at) {
      return { finish: false, reason: 'cancelled' };
    }
    // A trial without a card ends cancelled, not charged: Stripe applies
    // missing_payment_method at once (measured on the sandbox, 26 Nov 2026).
    // The customer adds a card first.
    if (!(await this.hasPaymentMethod(trialing, 'always'))) {
      return { finish: false, reason: 'no-card' };
    }

    const updated = await stripe.subscriptions.update(trialing.id, {
      trial_end: 'now',
      expand: ['latest_invoice'],
    });
    if (updated.status === 'active') {
      return { finish: true };
    }

    // Usually the bank wants 3-D Secure for the first real charge; the
    // hosted invoice page is where the customer completes it.
    const invoice = updated.latest_invoice as Stripe.Invoice | null;
    return {
      finish: false,
      reason: 'payment-incomplete',
      url: invoice?.hosted_invoice_url || undefined,
    };
  }

  async checkDiscount(customer: string) {
    if (!process.env.STRIPE_DISCOUNT_ID || !customer) {
      return false;
    }

    let list: Stripe.ApiList<Stripe.Charge>;
    try {
      list = await stripe.charges.list({
        customer,
        limit: 1,
      });
    } catch (err) {
      // Same stale id as in getCustomerSubscriptions: no customer, no charges,
      // so there is nothing to discount. The billing page must still open.
      if (isMissingCustomerError(err)) {
        return false;
      }
      throw err;
    }

    if (!list.data.filter((f) => f.amount > 1000).length) {
      return false;
    }

    const currentUserSubscription = {
      data: (
        await stripe.subscriptions.list({
          customer,
          status: 'all',
          limit: 100,
          expand: ['data.discounts'],
        })
      ).data.find((f) => f.status === 'active' || f.status === 'trialing'),
    };

    // Guard the inner value, not the always-truthy wrapper object — otherwise
    // no-active-subscription falls through and applyDiscount later dereferences
    // `.data.id` (500).
    if (!currentUserSubscription.data) {
      return false;
    }

    if (
      currentUserSubscription.data?.items.data[0]?.price.recurring?.interval ===
        'year' ||
      currentUserSubscription.data?.discounts.length
    ) {
      return false;
    }

    return true;
  }

  async applyDiscount(customer: string) {
    const check = await this.checkDiscount(customer);
    if (!check) {
      return false;
    }

    const currentUserSubscription = {
      data: (
        await stripe.subscriptions.list({
          customer,
          status: 'all',
          limit: 100,
          expand: ['data.discounts'],
        })
      ).data.find((f) => f.status === 'active' || f.status === 'trialing'),
    };

    if (!currentUserSubscription.data) {
      return false;
    }

    await stripe.subscriptions.update(currentUserSubscription.data.id, {
      discounts: [
        {
          coupon: process.env.STRIPE_DISCOUNT_ID!,
        },
      ],
    });

    return true;
  }

  async checkSubscription(organizationId: string, subscriptionId: string) {
    const orgValue = await this._subscriptionService.checkSubscription(
      organizationId,
      subscriptionId
    );

    if (orgValue) {
      return 2;
    }

    const getCustomerSubscriptions = await this.getCustomerSubscriptions(
      organizationId
    );
    if (getCustomerSubscriptions.data.length === 0) {
      return 0;
    }

    const subscription = getCustomerSubscriptions.data.find(
      (p) => p.metadata.uniqueId === subscriptionId
    );
    if (subscription?.canceled_at) {
      // A trial refused because the card (3) or the email (4) already had one
      // is not a failed payment: the page says why and offers the plan
      // without a trial (rejectRepeatTrial sets the reason before cancelling).
      const rejected = subscription.metadata?.trial_rejected;
      return rejected === 'card'
        ? 3
        : rejected === 'email'
        ? 4
        : rejected === 'no_card'
        ? 5
        : 1;
    }

    return 0;
  }

  async embedded(
    organizationId: string,
    userId: string,
    request: BillingSubscribeDto
  ) {
    const id = makeId(10);
    const org = await this._organizationService.getOrgById(organizationId);
    const body = withSignupSource(request, org);
    const customer = await this.createOrGetCustomer(org!);
    // A checkout always starts a new subscription. An organisation that already
    // had one got a second on the same customer, and cancelling stopped only
    // the first. Plan changes go through subscribe(), which updates it.
    const subscriptions = await this.listSubscriptions(customer, organizationId);
    const live = subscriptions.some(
      (subscription) =>
        // `incomplete` is a first payment that failed: trying again is fine.
        ['active', 'trialing', 'past_due', 'unpaid'].includes(
          subscription.status
        )
    );
    if (live) {
      throw new HttpException(
        'This organization already has a subscription. Change the plan from the billing page instead.',
        409
      );
    }
    const buyer = this.buyerAsked(body);
    const findPrice = await this.planPrice(body, buyer);

    const checkout = await this.createEmbeddedCheckout(
      id,
      customer,
      body,
      findPrice!.id,
      userId,
      buyer
    );
    // The plan screen opens with "Your free trial has ended" for a trial
    // without a card that ran to its end (not one cancelled earlier).
    const trialEnded = await this.anyRanOut(subscriptions);
    return { ...checkout, trialEnded };
  }

  // The price follows the VAT number. Stripe checks an EU number against VIES
  // after the checkout, or after it was added on the portal, and leaves the
  // answer to us: its tax calculation looks at the format only
  // (docs.stripe.com/tax/checkout/tax-ids, "Validation").
  async taxIdChecked(event: Stripe.CustomerTaxIdUpdatedEvent) {
    const customer = idOf(event.data.object.customer);
    if (
      !sellsNet(currentMarket()) ||
      event.data.object.type !== 'eu_vat' ||
      !customer
    ) {
      return { ok: true, skipped: 'no price for businesses' };
    }
    const org = await this._organizationService.getOrgByCustomerId(customer);
    if (!org) {
      return { ok: true, skipped: 'no organisation' };
    }
    // As Stripe holds it now: events come late and out of order.
    const taxId = (
      await stripe.customers.listTaxIds(customer, { limit: 100 })
    ).data.find((t) => t.id === event.data.object.id);
    const status = taxId?.verification?.status;
    if (status === 'verified') {
      await this.moveToBuyerPrice(org.id, customer, 'business');
      return { ok: true };
    }
    if (status !== 'unverified') {
      if (status === 'unavailable') {
        this._logger.warn(
          `Customer ${customer}: VIES could not check the VAT number, check it by hand`
        );
      }
      return { ok: true, skipped: `VAT number ${status ?? 'removed'}` };
    }
    // The price first: a retry after a failure in between still finds the
    // number and finishes.
    await this.moveToBuyerPrice(org.id, customer, 'consumer');
    await stripe.customers.deleteTaxId(customer, taxId!.id);
    await this._notificationService.inAppNotification(
      org.id,
      'Your EU VAT number was not confirmed',
      `The EU register (VIES) did not confirm the VAT number you gave us, so we removed it and your next invoice will include VAT. If the number is right, check that it is active in VIES and add it again in Billing: ${process.env.FRONTEND_URL}/billing`,
      true,
      false,
      'info'
    );
    return { ok: true };
  }

  // A business that takes its VAT number off the account pays the price with
  // VAT again, unless another number still stands.
  async taxIdRemoved(event: Stripe.CustomerTaxIdDeletedEvent) {
    const customer = idOf(event.data.object.customer);
    if (
      !sellsNet(currentMarket()) ||
      event.data.object.type !== 'eu_vat' ||
      !customer
    ) {
      return { ok: true, skipped: 'no price for businesses' };
    }
    const org = await this._organizationService.getOrgByCustomerId(customer);
    if (!org) {
      return { ok: true, skipped: 'no organisation' };
    }
    const left = (
      await stripe.customers.listTaxIds(customer, { limit: 100 })
    ).data.some(
      (t) => t.type === 'eu_vat' && t.verification?.status !== 'unverified'
    );
    if (left) {
      return { ok: true, skipped: 'another VAT number' };
    }
    await this.moveToBuyerPrice(org.id, customer, 'consumer');
    return { ok: true };
  }

  // Moves a subscription between the price with VAT and the one without, from
  // the next invoice. A lower plan waiting for the renewal moves too: it is
  // written on the subscription before its schedule is released, so that a
  // retry after a failure in between still finds it.
  private async moveToBuyerPrice(
    organizationId: string,
    customer: string,
    buyer: Buyer
  ) {
    const listed = (
      await this.listSubscriptions(customer, organizationId)
    ).find(isLiveSubscription);
    if (
      !listed ||
      (buyerOf(listed) === buyer && !listed.metadata?.waitingPlan)
    ) {
      return;
    }
    const live = await stripe.subscriptions.retrieve(listed.id, {
      expand: ['items.data.price.product'],
    });
    const { billing, period } = this.planOfSubscription(live);
    if (!billing || billing === 'TEAM' || !period) {
      return;
    }
    // A price from before a price change is not replaced with today's.
    if (
      live.items.data[0].price.unit_amount !==
      planAmount(billing, period, currentMarket(), buyerOf(live))
    ) {
      this._logger.error(
        `Subscription ${live.id} is not on a current price: move it to the ${buyer} price by hand`
      );
      return;
    }
    const price = await this.planPrice({ billing, period }, buyer);
    const { waitingPlan, ...metadata } = live.metadata ?? {};
    const scheduled = await this.pendingChange(organizationId);
    // "PRO MONTHLY > STANDARD MONTHLY". It counts only while the plan it was
    // written for is still the one that runs.
    const [from, to] = (waitingPlan || '').split(' > ');
    const [billingLeft, periodLeft] =
      from === `${billing} ${period}` && to ? to.split(' ') : [];
    const next = {
      billing: scheduled.billing ?? billingLeft,
      period: scheduled.period ?? periodLeft,
    } as BillingSubscribeDto;
    const waits = !!next.billing && !!next.period;
    if (waits) {
      await stripe.subscriptions.update(live.id, {
        metadata: {
          waitingPlan: `${billing} ${period} > ${next.billing} ${next.period}`,
        },
      });
    }
    await this.releaseSchedule(live);
    const updated = await stripe.subscriptions.update(live.id, {
      proration_behavior: 'none',
      items: [{ id: live.items.data[0].id, price: price.id, quantity: 1 }],
    });
    if (waits) {
      await this.scheduleDowngrade(
        { ...updated, metadata },
        await this.planPrice(next, buyer),
        { ...metadata, ...next },
        next
      );
    }
    if (waits || waitingPlan) {
      // An empty value removes the key.
      await stripe.subscriptions.update(live.id, {
        metadata: { waitingPlan: '' },
      });
    }
  }

  // Who the checkout is for. Only a market with a price of its own for
  // businesses knows the difference.
  private buyerAsked(body: BillingSubscribeDto): Buyer {
    return sellsNet(currentMarket()) && body.buyer === 'business'
      ? 'business'
      : 'consumer';
  }

  // The price of a plan and period in this market's currency: the live one,
  // else a new one. Stale USD prices exist in the account: a $29 price must
  // not match PRO £29 and check out in the wrong currency.
  private async planPrice(
    body: Pick<BillingSubscribeDto, 'billing' | 'period'>,
    buyer: Buyer = 'consumer'
  ): Promise<Stripe.Price> {
    const market = currentMarket();
    const findProduct = await this.findOrCreateProduct(body.billing);
    const amount = planAmount(body.billing, body.period, market, buyer);
    const interval = body.period === 'MONTHLY' ? 'month' : 'year';
    // Said on the price itself where a business has its own: the two differ
    // in what the tax does to them. Stripe never changes it on a price.
    const taxBehavior = !sellsNet(market)
      ? undefined
      : buyer === 'business'
      ? ('exclusive' as const)
      : ('inclusive' as const);
    const pricesList = await stripe.prices.list({
      active: true,
      product: findProduct!.id,
      limit: 100,
    });
    return (
      pricesList.data.find(
        (p) =>
          p?.currency === market.currency &&
          p?.recurring?.interval?.toLowerCase() === interval &&
          p?.unit_amount === amount &&
          (!taxBehavior || p?.tax_behavior === taxBehavior)
      ) ||
      (await stripe.prices.create({
        active: true,
        product: findProduct!.id,
        currency: market.currency,
        nickname:
          body.billing +
          ' ' +
          body.period +
          (buyer === 'business' ? ' NET' : ''),
        unit_amount: amount,
        recurring: { interval },
        ...(taxBehavior ? { tax_behavior: taxBehavior } : {}),
      }))
    );
  }

  // Whether Stripe has a card to charge when the trial ends: the
  // subscription's own payment method or the customer's default for
  // invoices (what the portal's "add a card" sets). Stripe checks the same
  // two, and the old default_source, before applying missing_payment_method.
  //
  // `adopt` also looks for a card that is attached to the customer but is
  // nobody's default (adoptAttachedCard): 'always', or 'throttled' for the
  // trial bar, which asks on every page.
  private async hasPaymentMethod(
    subscription: Stripe.Subscription,
    adopt?: 'always' | 'throttled'
  ) {
    if (subscription.default_payment_method || subscription.default_source) {
      return true;
    }
    // Already expanded by the caller (trialStatus): no second request.
    const customer =
      typeof subscription.customer === 'object' && subscription.customer
        ? subscription.customer
        : await stripe.customers.retrieve(subscription.customer as string);
    if (!customer || customer.deleted) {
      return false;
    }
    const full = customer as Stripe.Customer;
    if (full.invoice_settings?.default_payment_method || full.default_source) {
      return true;
    }
    if (!adopt || subscription.status !== 'trialing') {
      return false;
    }
    if (
      adopt === 'throttled' &&
      (await ioRedis.set(trialCardLookKey(full.id), '1', 'EX', 30, 'NX')) !==
        'OK'
    ) {
      return false;
    }
    return this.adoptAttachedCard(full.id, subscription.created);
  }

  // A trial without a card gets one on the portal's "add a card" page, which
  // is documented to make it the customer's default for invoices. When the
  // card ends up attached and nobody's default, Stripe sees no payment method
  // and cancels the trial at its end, although the customer gave a card. The
  // newest card the customer attached is made that default here. Only a card
  // added since the trial began (`since`, the subscription's start): an older
  // one, left from an earlier plan, was not given for this trial.
  private async adoptAttachedCard(
    customer: string,
    since: number
  ): Promise<boolean> {
    try {
      const { data } = await stripe.paymentMethods.list({
        customer,
        type: 'card',
        limit: 100,
      });
      const newest = data
        .filter((method) => method.created >= since)
        .sort((a, b) => b.created - a.created)[0];
      if (!newest) {
        return false;
      }
      await stripe.customers.update(customer, {
        invoice_settings: { default_payment_method: newest.id },
      });
      this._logger.warn(
        `Customer ${customer}: a card added during the trial had not become the default, set now`
      );
      return true;
    } catch (err) {
      this._logger.warn(
        `Customer ${customer}: could not look for a card added during the trial (${
          err instanceof Error ? err.message : String(err)
        })`
      );
      return false;
    }
  }

  // The free trial starts here, without a card (sign-ups stopped at the card
  // form). The subscription
  // trials for TRIAL_DAYS with no payment method; Stripe cancels it at the
  // end unless a card was added (Billing → "Add a card", the portal), and
  // customer.subscription.deleted ends the plan as any cancel does. One trial
  // per email: the mark is reserved before the subscription exists and
  // written on the customer at once; two clicks or two tabs start one.
  //
  // Stripe calls trial_period_days with missing_payment_method its "legacy"
  // path and recommends trial offers for new integrations (docs "Free
  // trials", read 26 Nov 2026), with no removal date. Trial offers count the
  // trial in periods of a trial price (five days = a daily £0 price on every
  // plan, which the docs do not show), put the trial end on each item instead
  // of trial_end, which all of billing reads, and work with Checkout only in
  // a private preview. To be looked at again when they take days.
  async startTrial(
    organizationId: string,
    userId: string,
    request: BillingSubscribeDto,
    allowTrial: boolean,
    ip?: string
  ): Promise<{ id: string }> {
    const org = await this._organizationService.getOrgById(organizationId);
    const body = withSignupSource(request, org);
    // FREE is not a plan to try (the DTO takes the paid tiers only).
    if (!pricing[body.billing] || (body.billing as string) === 'FREE') {
      throw new HttpException('Choose a plan for your trial.', 400);
    }
    if (!allowTrial) {
      throw new HttpException(
        'This account has already had its free trial. Choose a plan to subscribe.',
        409
      );
    }
    // One start at a time: a double click or a second tab waits for the
    // first, which the live-subscription check below then sees.
    const lock = `start-trial:${organizationId}`;
    if ((await ioRedis.set(lock, '1', 'EX', 60, 'NX')) !== 'OK') {
      throw new HttpException(
        'Your trial is already starting. Reload the page in a few seconds.',
        409
      );
    }
    try {
      return await this.createTrial(
        organizationId,
        userId,
        body,
        org!,
        ip
      );
    } finally {
      await ioRedis.del(lock);
    }
  }

  private async createTrial(
    organizationId: string,
    userId: string,
    body: TrackedSubscribe,
    org: Organization,
    ip?: string
  ): Promise<{ id: string }> {
    const customer = await this.createOrGetCustomer(org);
    const live = (await this.listSubscriptions(customer, organizationId)).some(
      (subscription) =>
        ['active', 'trialing', 'past_due', 'unpaid'].includes(
          subscription.status
        )
    );
    if (live) {
      throw new HttpException(
        'This organization already has a subscription. Change the plan from the billing page instead.',
        409
      );
    }
    const user = await this._userService.getUserById(userId);
    const email = trialEmailKey(user?.email);
    if (!email) {
      throw new HttpException(
        'A free trial needs an email address on your account. Choose a plan to subscribe.',
        409
      );
    }
    if (await this.trialMarkUsedBefore('email', email, customer)) {
      await this._organizationService.endTrialOffer(organizationId);
      throw new HttpException(
        'This email address has already been used for a Postra trial. Choose a plan to subscribe.',
        409
      );
    }

    const id = makeId(10);
    const price = await this.planPrice(body);
    const taxed = collectsTax(currentMarket());
    let created: Stripe.Subscription;
    try {
      if (taxed) {
        await this.locateForTax(customer, ip);
      }
      created = await stripe.subscriptions.create({
        customer,
        items: [{ price: price.id, quantity: 1 }],
        trial_period_days: TRIAL_DAYS,
        ...(taxed ? { automatic_tax: { enabled: true } } : {}),
        trial_settings: {
          end_behavior: { missing_payment_method: 'cancel' },
        },
        // A card added during the trial (the portal) is the one the first
        // invoice is charged to.
        payment_settings: { save_default_payment_method: 'on_subscription' },
        metadata: {
          service: 'gitroom',
          ...body,
          userId,
          uniqueId: id,
          trial_no_card: '1',
        },
      });
    } catch (err) {
      await this.releaseTrialMarks({ customer, card: null, email });
      throw err;
    }
    // The trial has started once Stripe made it. The webhook writes the same
    // mark and Stripe retries it, so a failed write here is not the
    // customer's error.
    try {
      await stripe.customers.update(customer, {
        metadata: { trial_email: email },
      });
    } catch (err) {
      this._logger.warn(
        `Trial email mark on ${customer} not written yet: ${
          (err as Error)?.message
        }`
      );
    }
    await this.trialStarted(organizationId, body.billing, created.trial_end);
    return { id };
  }

  // Stripe refuses a subscription with automatic tax for a customer it cannot
  // place in a country, and a trial starts with neither an address nor a
  // card. The address the request came from is enough for it
  // (docs.stripe.com/tax/customer-locations); the billing details of the card
  // added later count before it. An address Stripe cannot place (a private
  // network, some VPNs) falls back to the market's own country.
  private async locateForTax(customer: string, ip?: string) {
    const known = await stripe.customers.retrieve(customer);
    if (!known.deleted && (known as Stripe.Customer).address?.country) {
      return;
    }
    if (ip) {
      try {
        await stripe.customers.update(customer, {
          tax: { ip_address: ip, validate_location: 'immediately' },
        });
        return;
      } catch (err) {
        this._logger.warn(
          `Customer ${customer}: Stripe could not place the address of the request (${
            (err as Error)?.message
          }), using ${currentMarket().country}`
        );
      }
    }
    await stripe.customers.update(customer, {
      address: { country: currentMarket().country },
    });
  }

  // The trial's welcome: when it ends, what it includes, how to keep the
  // plan. A failed notice does not undo a trial that has started.
  private async trialStarted(
    organizationId: string,
    billing: string,
    trialEnd?: number | null
  ) {
    try {
      const ends = trialEnd
        ? new Intl.DateTimeFormat('en-GB', {
            day: 'numeric',
            month: 'long',
            timeZone: currentMarket().timeZone,
          }).format(new Date(trialEnd * 1000))
        : null;
      // The mail of this notice carries the welcome ("six things worth
      // knowing") when the organisation has not had it yet.
      await this._notificationService.welcome(organizationId, {
        subject: 'Your Postra free trial has started',
        message: `Your ${TRIAL_DAYS}-day free trial of Postra ${planLabel(
          billing
        )} has started${
          ends ? ` and ends on ${ends}` : ''
        }. It includes ${TRIAL_CHANNEL_CAP} channels, ${
          TRIAL_LIMITS.posts_per_month
        } posts, ${TRIAL_AI_IMAGES} AI images, ${TRIAL_VIDEO_CLIPS} AI video, ${TRIAL_AGENT_MESSAGES} questions to the AI assistant and ${TRIAL_AI_ACTIONS_PER_DAY} AI actions a day for writing and editing; your plan's full limits start with your first payment. To keep your plan after the trial, add a card in Billing: ${
          process.env.FRONTEND_URL
        }/billing. Without a card, nothing is charged when the trial ends.`,
      });
    } catch (err) {
      this._logger.warn(
        `Trial welcome for ${organizationId} not sent: ${
          (err as Error)?.message
        }`
      );
    }
  }

  // Whether the trial the billing pages promise still stands for this person.
  // They read the organisation's offer, and an email that already had a trial
  // was promised seven free days and charged at checkout. Organisations
  // without a plan only; cached briefly, and a used email ends the offer.
  async trialOffered(
    organizationId: string,
    customer: string | null | undefined,
    email: string | null | undefined,
    allowTrial: boolean
  ) {
    const key = trialEmailKey(email);
    if (!allowTrial || !key) {
      return allowTrial;
    }
    const cacheKey = `trial-offer:${organizationId}:${key}`;
    try {
      const cached = await ioRedis.get(cacheKey);
      if (cached) {
        return cached === '1';
      }
      const used = await this.trialMarkedElsewhere(
        'email',
        key,
        customer || ''
      );
      if (used) {
        await this._organizationService.endTrialOffer(organizationId);
      }
      await ioRedis.set(cacheKey, used ? '0' : '1', 'EX', 600);
      return !used;
    } catch (err) {
      // The checkout checks again; the page only loses the right wording.
      this._logger.warn(
        `Trial offer check failed for ${organizationId}: ${
          (err as Error)?.message
        }`
      );
      return allowTrial;
    }
  }

  async subscribe(
    organizationId: string,
    userId: string,
    request: BillingSubscribeDto
  ) {
    const id = makeId(10);
    const org = await this._organizationService.getOrgById(organizationId);
    const body = withSignupSource(request, org);
    const customer = await this.createOrGetCustomer(org!);

    const getCurrentSubscriptions =
      await this._subscriptionService.getSubscription(organizationId);

    if (!getCurrentSubscriptions) {
      const buyer = this.buyerAsked(body);
      return this.createCheckoutSession(
        id,
        customer,
        body,
        (await this.planPrice(body, buyer)).id,
        userId,
        buyer
      );
    }

    const currentUserSubscription = {
      data: (
        await stripe.subscriptions.list({
          customer,
          status: 'all',
          limit: 100,
        })
      ).data.filter((f) => f.status === 'active' || f.status === 'trialing'),
    };

    const live = currentUserSubscription.data[0];
    // A business stays on the price without VAT when it changes plan.
    const findPrice = await this.planPrice(body, buyerOf(live));
    const metadata = {
      service: 'gitroom',
      ...body,
      userId,
      id,
    };

    // A lower plan starts with the next billing period, as the subscription
    // terms say: the plan paid for stays until then and nothing is credited.
    // Changing at once put the unused part on the Stripe balance, where it
    // was lost on cancelling. A trial has nothing paid: at once.
    if (
      waitsForRenewal(
        live,
        getCurrentSubscriptions.subscriptionTier,
        body.billing
      )
    ) {
      return this.scheduleDowngrade(live, findPrice!, metadata, body);
    }

    try {
      // Anything else replaces a downgrade waiting for the renewal.
      await this.releaseSchedule(live);
      const updated = await stripe.subscriptions.update(live.id, {
        cancel_at_period_end: false,
        metadata,
        proration_behavior: 'always_invoice',
        items: [
          {
            id: live.items.data[0].id,
            price: findPrice!.id,
            quantity: 1,
          },
        ],
        expand: ['latest_invoice'],
      });

      // A change during the trial keeps the subscription trialing: nothing is
      // charged until the trial ends, so it is a success too.
      if (updated.status === 'active' || updated.status === 'trialing') {
        return { id };
      }

      // Stripe does not throw when the proration invoice is not paid: the
      // subscription goes past_due and the answer here read as a success,
      // while the customer's bank wanted 3-D Secure or had declined the card
      // (upstream 3adec5ef5, 96e037ee7). The plan changes once Stripe
      // collects: syncSubscription keeps the current tier while past_due.
      const invoice = updated.latest_invoice as Stripe.Invoice | null;
      const payment = await this.invoicePaymentState(invoice);
      if (payment === 'card-declined') {
        const { url } = await this.createBillingPortalLink(customer);
        return { portal: url };
      }
      return {
        id,
        paymentIncomplete: true,
        url: invoice?.hosted_invoice_url || undefined,
      };
    } catch (err) {
      const { url } = await this.createBillingPortalLink(customer);
      return {
        portal: url,
      };
    }
  }

  // What stopped an invoice from being paid at once: a card the bank turned
  // down ('card-declined'), a payment the bank wants confirmed on-session
  // ('requires-action'), or nothing we can name ('unknown').
  private async invoicePaymentState(
    invoice: Stripe.Invoice | null
  ): Promise<'card-declined' | 'requires-action' | 'unknown'> {
    if (!invoice?.id || invoice.status !== 'open') {
      return 'unknown';
    }
    const full = await stripe.invoices.retrieve(invoice.id, {
      expand: ['payments.data.payment.payment_intent'],
    });
    const intent = full.payments?.data
      .map((p) => p.payment.payment_intent)
      .find((p): p is Stripe.PaymentIntent => typeof p === 'object' && !!p);
    if (!intent) {
      return 'unknown';
    }
    if (intent.status === 'requires_payment_method') {
      return 'card-declined';
    }
    if (
      intent.status === 'requires_action' ||
      intent.status === 'requires_confirmation'
    ) {
      return 'requires-action';
    }
    return 'unknown';
  }

  // A customer who bought without a trial has had no welcome yet; one who
  // started with a trial got it then, and is not sent it again
  // (NotificationService.welcome sends it once per organisation). A welcome
  // that could not be sent does not fail the payment's webhook.
  private async welcomeNewCustomer(customer: string) {
    try {
      const org = await this._organizationService.getOrgByCustomerId(customer);
      if (org) {
        await this._notificationService.welcome(org.id);
      }
    } catch (err) {
      this._logger.warn(
        `Welcome mail for ${customer} not sent: ${(err as Error)?.message}`
      );
    }
  }

  async paymentSucceeded(event: Stripe.InvoicePaymentSucceededEvent) {
    // get subscription from payment
    const subscriptionId =
      event.data.object.parent?.subscription_details?.subscription;
    // The £0 invoice that starts a trial is not a purchase.
    if (!subscriptionId || event.data.object.amount_paid <= 0) {
      return { ok: true };
    }
    // The first payment of a new subscription makes the unpaid invoices of
    // the cancelled ones obsolete.
    if (event.data.object.billing_reason === 'subscription_create') {
      await this.voidUnpaidInvoices(event.data.object.customer as string);
    }
    // On every payment, not only the first of a subscription: a welcome that
    // could not be sent when the trial started is sent with the payment that
    // follows it. An organisation that has had it gets nothing.
    await this.welcomeNewCustomer(event.data.object.customer as string);
    return { ok: true };
  }

  async getCharges(organizationId: string): Promise<ChargeSummary[]> {
    const org = await this._organizationService.getOrgById(organizationId);
    if (!org?.paymentId) {
      return [];
    }

    let charges: Stripe.ApiList<Stripe.Charge>;
    try {
      charges = await stripe.charges.list({
        customer: org.paymentId,
        limit: 100,
      });
    } catch (err) {
      // A customer Stripe has forgotten has no invoices either — show an empty
      // billing history instead of breaking the page.
      if (isMissingCustomerError(err)) {
        return [];
      }
      throw err;
    }

    const chargeList = charges.data
      .filter((f) => f.status === 'succeeded')
      .map((charge) => ({
        id: charge.id,
        amount: charge.amount,
        currency: charge.currency,
        created: charge.created,
        status: charge.status,
        refunded: charge.refunded,
        amount_refunded: charge.amount_refunded,
        description: charge.description,
        receipt_url: charge.receipt_url || null,
        payment_intent: idOf(
          charge.payment_intent as string | { id: string } | null
        ),
      }));

    // A charge no longer names its invoice (removed from the API with
    // 2025-03-31.basil; Postra is on 2026-10-28): the PDF stayed empty in the
    // admin. An invoice lists its payments, each with its PaymentIntent,
    // which the charge has. One request for the customer's invoices.
    const invoiceByIntent: Record<string, { id: string; pdf: string | null }> =
      {};
    try {
      const invoices = await stripe.invoices.list({
        customer: org.paymentId,
        limit: 100,
        expand: ['data.payments'],
      });
      for (const invoice of invoices.data) {
        for (const payment of invoice.payments?.data ?? []) {
          const intent = idOf(
            payment.payment?.payment_intent as string | { id: string } | null
          );
          if (intent && invoice.id) {
            invoiceByIntent[intent] = {
              id: invoice.id,
              pdf: invoice.invoice_pdf ?? null,
            };
          }
        }
      }
    } catch {
      // The history still shows the charges and their receipts.
    }

    return chargeList.map(({ payment_intent, ...charge }) => {
      const invoice = payment_intent ? invoiceByIntent[payment_intent] : undefined;
      return {
        ...charge,
        invoice: invoice?.id ?? null,
        invoice_pdf: invoice?.pdf ?? null,
      };
    });
  }

  async refundCharges(organizationId: string, chargeIds: string[]) {
    const org = await this._organizationService.getOrgById(organizationId);
    if (!org?.paymentId) {
      throw new Error('No payment customer found for this organization');
    }

    const refunded: string[] = [];
    const failed: string[] = [];

    for (const chargeId of chargeIds) {
      try {
        // Never refund a charge that isn't this org's — chargeIds come from
        // the client and must be bound to the org's Stripe customer.
        const charge = await stripe.charges.retrieve(chargeId);
        if (charge.customer !== org.paymentId) {
          failed.push(chargeId);
          continue;
        }
        await stripe.refunds.create({ charge: chargeId });
        refunded.push(chargeId);
      } catch (err) {
        failed.push(chargeId);
      }
    }

    return { refunded, failed };
  }

  async cancelSubscription(organizationId: string) {
    const org = await this._organizationService.getOrgById(organizationId);
    if (!org?.paymentId) {
      throw new Error('No payment customer found for this organization');
    }

    const customer = org.paymentId;

    const subscriptions = (
      await this.listSubscriptions(customer, organizationId)
    ).filter(isLiveSubscription);

    if (!subscriptions.length) {
      throw new Error('No active subscription found');
    }

    for (const subscription of subscriptions) {
      await this.releaseSchedule(subscription);
      await stripe.subscriptions.cancel(subscription.id);
    }
    await this._subscriptionService.deleteSubscription(customer);
    await this.voidUnpaidInvoices(customer);

    return { cancelled: true };
  }

  // Account-deletion path. Unlike cancelSubscription() it is a no-op when the
  // organization has no Stripe customer or no live subscription, and it cancels
  // immediately (no cancel_at_period_end) — the account is about to be erased,
  // so nothing may keep charging the card. DB Subscription rows are not touched
  // here; they cascade away with the organization.
  async cancelAllSubscriptionsForDeletedAccount(organizationId: string) {
    const org = await this._organizationService.getOrgById(organizationId);
    if (!org?.paymentId) {
      return;
    }

    // Everything that can still bill, `incomplete` included (its open invoice
    // could still be paid); `incomplete_expired` is already final.
    const subscriptions = (
      await this.listSubscriptions(org.paymentId, organizationId)
    ).filter(
      (f) => f.status !== 'canceled' && f.status !== 'incomplete_expired'
    );

    for (const subscription of subscriptions) {
      await this.releaseSchedule(subscription);
      await stripe.subscriptions.cancel(subscription.id);
    }
    await this.voidUnpaidInvoices(org.paymentId);
  }
}
