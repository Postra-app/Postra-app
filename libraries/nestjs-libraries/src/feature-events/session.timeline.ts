/**
 * What one account did, screen by screen: its feature events in order, cut
 * into sessions. Built for the question "somebody registered and left: where
 * from?".
 *
 * It reads only what the feature events hold: the name of a screen with ids
 * replaced, the name of a feature, whether it worked, and times. Nothing of
 * what was on a screen is recorded anywhere, so nothing of it is here.
 */
export interface TimelineEvent {
  createdAt: Date;
  feature: string;
  outcome: string;
  code?: string | null;
  durationMs?: number | null;
  client: string;
  provider?: string | null;
  browser?: string | null;
  // Who did it, when the request had somebody signed in.
  userId?: string | null;
}

export interface TimelineStep {
  at: Date;
  // A screen that came up, something done on it, or the tab being left.
  kind: 'screen' | 'action' | 'left';
  name: string;
  outcome: string;
  // How long a screen was up; unknown for the last one when the browser
  // never said the tab was left.
  seconds: number | null;
}

export interface TimelineSession {
  startedAt: Date;
  endedAt: Date;
  client: string;
  browser: string | null;
  steps: TimelineStep[];
  // The screen that was up when the session ended.
  lastScreen: string | null;
  // Whether the browser said the tab was left (a session with no such word
  // ended some other way: the tab was killed, the phone went offline).
  left: boolean;
}

/** Events further apart than this belong to two visits. */
export const SESSION_GAP_MS = 30 * 60_000;

export const PAGE_VIEW = 'page.view';
export const PAGE_LEFT = 'page.left';

/** "_p_:x_settings" (how a screen is kept as a code) -> "/p/:x/settings". */
export const screenOf = (code?: string | null) =>
  code ? code.replace(/_/g, '/') : '/';

const seconds = (from: Date, to: Date) =>
  Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000));

const nameOf = (event: TimelineEvent) =>
  event.provider ? `${event.feature} ${event.provider}` : event.feature;

export const buildSessionTimeline = (
  events: TimelineEvent[]
): TimelineSession[] => {
  const ordered = [...events].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
  );
  const sessions: TimelineSession[] = [];
  let session: TimelineSession | undefined;
  // The screen that is up, waiting for its length.
  let open: TimelineStep | undefined;

  const close = (at: Date, exact?: number | null) => {
    if (!open) return;
    open.seconds =
      typeof exact === 'number' ? Math.round(exact / 1000) : seconds(open.at, at);
    open = undefined;
  };

  for (const event of ordered) {
    if (
      !session ||
      event.createdAt.getTime() - session.endedAt.getTime() > SESSION_GAP_MS
    ) {
      // The last screen of the visit before keeps an unknown length.
      open = undefined;
      session = {
        startedAt: event.createdAt,
        endedAt: event.createdAt,
        client: event.client,
        browser: event.browser ?? null,
        steps: [],
        lastScreen: null,
        left: false,
      };
      sessions.push(session);
    }
    session.endedAt = event.createdAt;
    if (!session.browser && event.browser) session.browser = event.browser;

    if (event.feature === PAGE_VIEW) {
      close(event.createdAt);
      const step: TimelineStep = {
        at: event.createdAt,
        kind: 'screen',
        name: screenOf(event.code),
        outcome: event.outcome,
        seconds: null,
      };
      session.steps.push(step);
      session.lastScreen = step.name;
      session.left = false;
      open = step;
    } else if (event.feature === PAGE_LEFT) {
      // The browser measured this one itself; trust it for the same screen.
      const same = open && open.name === screenOf(event.code);
      close(event.createdAt, same ? event.durationMs : undefined);
      session.steps.push({
        at: event.createdAt,
        kind: 'left',
        name: 'left',
        outcome: event.outcome,
        seconds: null,
      });
      session.lastScreen = screenOf(event.code);
      session.left = true;
    } else {
      session.steps.push({
        at: event.createdAt,
        kind: 'action',
        name: nameOf(event),
        outcome: event.outcome,
        seconds: null,
      });
    }
  }
  return sessions;
};

/**
 * The visits of a whole account. Two people of one team at the same time
 * are two visits, not one with their screens shuffled together: each person
 * and each client (browser, phone app) gets a timeline of its own, and the
 * visits come back in the order they started. What nobody signed in did
 * (the worker publishing a post) belongs to the one person there is, and is
 * left out when there are several, because it was on nobody's screen.
 */
export const buildAccountTimeline = (
  events: TimelineEvent[]
): TimelineSession[] => {
  const people = new Set(
    events.map((event) => event.userId).filter((id): id is string => !!id)
  );
  const streams = new Map<string, TimelineEvent[]>();
  for (const event of events) {
    if (people.size > 1 && !event.userId) continue;
    const key = `${people.size > 1 ? event.userId : ''}|${event.client}`;
    const list = streams.get(key) ?? [];
    list.push(event);
    streams.set(key, list);
  }
  return [...streams.values()]
    .flatMap(buildSessionTimeline)
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
};

const label = (step: TimelineStep) => {
  if (step.kind === 'screen') {
    return step.seconds === null ? step.name : `${step.name} ${step.seconds} s`;
  }
  if (step.kind === 'left') return 'left';
  return step.outcome === 'ok' ? step.name : `${step.name} (${step.outcome})`;
};

/**
 * One line for a session: "/launches 40 s → channels.add.open →
 * channels.connect.start facebook → left". The same step repeated in a row
 * is written once with its count; a long session keeps its start and its end.
 */
export const summariseSession = (session: TimelineSession, max = 14) => {
  const parts: { text: string; count: number }[] = [];
  for (const step of session.steps) {
    const text = label(step);
    const last = parts[parts.length - 1];
    if (last && last.text === text) {
      last.count += 1;
    } else {
      parts.push({ text, count: 1 });
    }
  }
  const words = parts.map((p) => (p.count > 1 ? `${p.text} ×${p.count}` : p.text));
  const head = Math.ceil(max / 2);
  const shown =
    words.length > max
      ? [
          ...words.slice(0, head),
          `… ${words.length - max} more …`,
          ...words.slice(words.length - (max - head)),
        ]
      : words;
  const end = session.left ? '' : ' → (no word that the tab was left)';
  return shown.join(' → ') + end;
};
