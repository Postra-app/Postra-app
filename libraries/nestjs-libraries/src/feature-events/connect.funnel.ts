/**
 * Where each attempt to connect a channel stopped.
 *
 * Built from the feature events alone (no post text, no names): one row per
 * attempt, with the last of six steps it reached.
 *
 *   1 opened     "Add channel" was opened               channels.add.open
 *   2 picked     a platform was picked                  channels.connect.start
 *   3 returned   back from the platform's sign-in page  channels.connect.return
 *   4 exchanged  the platform's code was accepted       channels.connect
 *   5 page       a page or an account has to be picked  channels.connect (PAGE_CHOICE)
 *   6 ready      the channel is connected               channels.connect / channels.connect.page
 *
 * An attempt that picked a platform and never came back stopped on the
 * platform's own page: that is where people who do not know their password
 * give up, and nothing else can see it.
 */
export interface FunnelEvent {
  createdAt: Date;
  feature: string;
  outcome: string;
  code?: string | null;
  client: string;
  provider?: string | null;
  browser?: string | null;
  // The attempt a step belongs to. Steps recorded before flows existed, and
  // the signed-in page choice, have none.
  flow?: string | null;
  organizationId?: string | null;
}

export type FunnelStop =
  // Step 1: opened "Add channel" and picked nothing.
  | 'picked_nothing'
  // Step 2: our own refusal before the platform (plan limit, not offered).
  | 'start_refused'
  // Step 2: went to the platform and did not come back.
  | 'left_at_platform'
  // Step 3: came back with the platform's refusal (Cancel is access_denied).
  | 'declined_at_platform'
  // Step 4: we or the platform refused the code.
  | 'exchange_refused'
  // Step 5: has to pick a page or an account, and has not.
  | 'page_not_picked';

export interface FunnelAttempt {
  organizationId: string;
  provider: string | null;
  client: string;
  browser: string | null;
  startedAt: Date;
  lastAt: Date;
  step: 1 | 2 | 3 | 4 | 5 | 6;
  status: 'ready' | 'stopped' | 'in_progress';
  stop: FunnelStop | null;
  code: string | null;
}

export interface FunnelSummary {
  opened: number;
  picked: number;
  returned: number;
  ready: number;
  inProgress: number;
  stops: Record<FunnelStop, number>;
  // Returns whose flow we could not match to an account (an expired or
  // missing state).
  unmatched: number;
}

/** How long a customer may still be on the platform's page. */
export const FUNNEL_PENDING_MINUTES = 30;

const START = new Set(['channels.connect.start', 'api.channels.connect.start']);
const PAGE = new Set(['channels.connect.page', 'channels.connect.page.public']);

/** Every feature the funnel reads. */
export const CONNECT_FUNNEL_FEATURES = [
  'channels.add.open',
  'channels.connect.return',
  'channels.connect',
  ...START,
  ...PAGE,
];

interface Open {
  attempt: FunnelAttempt;
  // A step-1 row waiting for a platform to be picked.
  openOnly: boolean;
}

export const buildConnectFunnel = (
  events: FunnelEvent[],
  now = new Date()
): { attempts: FunnelAttempt[]; summary: FunnelSummary } => {
  const pendingMs = FUNNEL_PENDING_MINUTES * 60_000;
  const sorted = [...events].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
  );
  const byOrg = new Map<string, Open[]>();
  let unmatched = 0;

  // The attempt a step belongs to: the one with the step's own flow when it
  // names one we saw start, so two attempts of one account at one platform
  // are not mixed up; otherwise the newest attempt the step fits.
  const flows = new Map<string, FunnelAttempt>();
  const attemptOf = (
    list: Open[],
    event: FunnelEvent,
    match: (attempt: FunnelAttempt) => boolean
  ): FunnelAttempt | undefined => {
    const known = event.flow
      ? flows.get(`${event.organizationId}:${event.flow}`)
      : undefined;
    if (known) return match(known) ? known : undefined;
    for (let i = list.length - 1; i >= 0; i--) {
      if (!list[i].openOnly && match(list[i].attempt)) return list[i].attempt;
    }
    return undefined;
  };

  for (const event of sorted) {
    const tracked =
      event.feature === 'channels.add.open' ||
      event.feature === 'channels.connect.return' ||
      event.feature === 'channels.connect' ||
      START.has(event.feature) ||
      PAGE.has(event.feature);
    if (!tracked) continue;
    if (!event.organizationId) {
      if (event.feature === 'channels.connect.return') unmatched++;
      continue;
    }
    const list = byOrg.get(event.organizationId) ?? [];
    byOrg.set(event.organizationId, list);
    const at = event.createdAt;
    const ok = event.outcome === 'ok';
    const code = event.code ?? null;
    const provider = event.provider ?? null;

    if (event.feature === 'channels.add.open') {
      const last = list[list.length - 1];
      // Opening it again while still choosing is the same visit.
      if (
        last?.openOnly &&
        at.getTime() - last.attempt.lastAt.getTime() < pendingMs
      ) {
        last.attempt.lastAt = at;
        continue;
      }
      list.push({
        openOnly: true,
        attempt: {
          organizationId: event.organizationId,
          provider: null,
          client: event.client,
          browser: event.browser ?? null,
          startedAt: at,
          lastAt: at,
          step: 1,
          status: 'in_progress',
          stop: null,
          code: null,
        },
      });
      continue;
    }

    if (START.has(event.feature)) {
      const last = list[list.length - 1];
      const fromOpen =
        last?.openOnly &&
        at.getTime() - last.attempt.lastAt.getTime() < pendingMs
          ? last
          : undefined;
      const attempt: FunnelAttempt = fromOpen
        ? fromOpen.attempt
        : {
            organizationId: event.organizationId,
            provider,
            client: event.client,
            browser: event.browser ?? null,
            startedAt: at,
            lastAt: at,
            step: 2,
            status: 'in_progress',
            stop: null,
            code: null,
          };
      if (fromOpen) {
        fromOpen.openOnly = false;
      } else {
        list.push({ openOnly: false, attempt });
      }
      if (event.flow) {
        flows.set(`${event.organizationId}:${event.flow}`, attempt);
      }
      attempt.provider = provider;
      attempt.client = event.client;
      attempt.browser = event.browser ?? attempt.browser;
      attempt.lastAt = at;
      attempt.step = 2;
      if (!ok) {
        attempt.status = 'stopped';
        attempt.stop = 'start_refused';
        attempt.code = code;
      }
      continue;
    }

    if (event.feature === 'channels.connect.return') {
      const attempt = attemptOf(
        list,
        event,
        (a) => a.provider === provider && a.step === 2 && a.status !== 'stopped'
      );
      if (!attempt) continue;
      attempt.lastAt = at;
      attempt.step = 3;
      // The page the customer came back to is where the rest happens.
      attempt.browser = event.browser ?? attempt.browser;
      if (!ok) {
        attempt.status = 'stopped';
        attempt.stop = 'declined_at_platform';
        attempt.code = code;
      }
      continue;
    }

    if (event.feature === 'channels.connect') {
      // The phone app's own sign-in (an SDK token) has no return step.
      const attempt = attemptOf(
        list,
        event,
        (a) =>
          a.provider === provider &&
          (a.step === 2 || a.step === 3 || a.step === 4) &&
          a.status !== 'ready' &&
          a.stop !== 'start_refused'
      );
      if (!attempt) continue;
      attempt.lastAt = at;
      if (!ok) {
        attempt.step = 4;
        attempt.status = 'stopped';
        attempt.stop = 'exchange_refused';
        attempt.code = code;
      } else if (code === 'PAGE_CHOICE') {
        attempt.step = 5;
        attempt.status = 'in_progress';
        attempt.stop = null;
        attempt.code = null;
      } else {
        attempt.step = 6;
        attempt.status = 'ready';
        attempt.stop = null;
        attempt.code = null;
      }
      continue;
    }

    // A page or an account was picked (the route names no platform).
    const attempt = attemptOf(list, event, (a) => a.step === 5);
    if (!attempt) continue;
    attempt.lastAt = at;
    if (ok) {
      attempt.step = 6;
      attempt.status = 'ready';
      attempt.stop = null;
      attempt.code = null;
    } else {
      attempt.code = code;
    }
  }

  const attempts: FunnelAttempt[] = [];
  for (const list of byOrg.values()) {
    for (const { attempt } of list) {
      if (
        attempt.status === 'in_progress' &&
        now.getTime() - attempt.lastAt.getTime() >= pendingMs
      ) {
        attempt.status = 'stopped';
        attempt.stop =
          attempt.step === 1
            ? 'picked_nothing'
            : attempt.step === 5
            ? 'page_not_picked'
            : attempt.step === 2
            ? 'left_at_platform'
            : // Came back, and the page never sent the code.
              'exchange_refused';
      }
      attempts.push(attempt);
    }
  }
  attempts.sort((a, b) => b.lastAt.getTime() - a.lastAt.getTime());

  return { attempts, summary: summariseConnectFunnel(attempts, unmatched) };
};

/** The counts above a list of attempts. */
export const summariseConnectFunnel = (
  attempts: FunnelAttempt[],
  unmatched = 0
): FunnelSummary => {
  const stops: Record<FunnelStop, number> = {
    picked_nothing: 0,
    start_refused: 0,
    left_at_platform: 0,
    declined_at_platform: 0,
    exchange_refused: 0,
    page_not_picked: 0,
  };
  for (const attempt of attempts) {
    if (attempt.stop && attempt.status === 'stopped') stops[attempt.stop]++;
  }
  return {
    opened: attempts.length,
    picked: attempts.filter((a) => a.step >= 2).length,
    returned: attempts.filter((a) => a.step >= 3).length,
    ready: attempts.filter((a) => a.status === 'ready').length,
    inProgress: attempts.filter((a) => a.status === 'in_progress').length,
    stops,
    unmatched,
  };
};
