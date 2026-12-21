// The controller pulls in IntegrationManager, which reaches every provider —
// including nostr-tools, whose ESM build jest does not parse. Nothing here
// touches a provider.
jest.mock('nostr-tools', () => ({
  getPublicKey: jest.fn(),
  Relay: class {},
  finalizeEvent: jest.fn(),
  SimplePool: class {},
}));
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { sanitize: (v: string) => v },
}));

const store = new Map<string, string>();
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
  },
}));

import { NoAuthIntegrationsController } from './no.auth.integrations.controller';

/**
 * ⛔ The app could not connect a single channel.
 *
 * The OAuth provider redirects the *browser* to the callback page, and that
 * page POSTs `/integrations/social-connect/:provider`. On a phone the browser
 * carries no Postra session (the app holds a token in secure storage, not a
 * cookie), so the POST answered `401 "You must be signed in to connect a
 * channel"` — measured on production 2026-09-19, and the gate fires *before*
 * the code is exchanged, so genuine consent at the provider changed nothing.
 *
 * ⛔ Relaxing that gate was never the answer: it is what stops an attacker
 * minting a `state` for their own organisation and having a victim's channel
 * connected into it. This route is the other way out — it tells the callback
 * page that the flow belongs to the app, so the page bounces `state`/`code`
 * back over `postra://` and the app finishes the exchange with the token it
 * already holds, passing the very same gate legitimately.
 */
const build = () =>
  new NoAuthIntegrationsController(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );

describe('GET /integrations/social-connect/:integration/handoff', () => {
  beforeEach(() => store.clear());

  it('hands an app-started flow back to the app scheme', async () => {
    store.set('redirect:st-1', 'postra://integrations');
    await expect(build().getConnectHandoff('st-1')).resolves.toEqual({
      handoff: true,
      url: 'postra://integrations',
    });
  });

  it('leaves a browser-started flow alone', async () => {
    store.set('redirect:st-2', 'https://app.postra.pl/launches');
    await expect(build().getConnectHandoff('st-2')).resolves.toEqual({
      handoff: false,
    });
  });

  // The consent tab the app opened, left behind after the app
  // finished the connection.
  it('says connected for a state an app-started flow already used', async () => {
    store.set('connected:st-9', '1');
    await expect(build().getConnectHandoff('st-9')).resolves.toEqual({
      handoff: false,
      connected: true,
    });
  });

  it('says no when the flow stored no return url at all', async () => {
    await expect(build().getConnectHandoff('st-unknown')).resolves.toEqual({
      handoff: false,
    });
  });

  it('says no without a state instead of reading Redis', async () => {
    await expect(build().getConnectHandoff('')).resolves.toEqual({
      handoff: false,
    });
    await expect(build().getConnectHandoff(undefined as any)).resolves.toEqual({
      handoff: false,
    });
  });

  /**
   * ⚠️ The callback page navigates to whatever comes back here, so the answer
   * is an allowlist of one scheme rather than "anything that is not http".
   * `redirectUrl` reaches Redis from an authenticated caller, so this cannot be
   * aimed at someone else's account — but it keeps the page from becoming a
   * general-purpose redirector.
   */
  it.each([
    'evil://steal',
    'javascript:alert(1)',
    'postra-evil://integrations',
    'http://app.postra.pl/launches',
    '//evil.example',
  ])('refuses to hand off to %s', async (url) => {
    store.set('redirect:st-3', url);
    await expect(build().getConnectHandoff('st-3')).resolves.toEqual({
      handoff: false,
    });
  });

  /**
   * The page asks here on every return from a platform, so this is the
   * funnel's "came back" step. Before, a customer who pressed Cancel at the
   * platform, or never came back, left nothing we could read.
   */
  describe('records the return from the platform', () => {
    const ask = async (state: any, error?: string) => {
      const req: any = {};
      await build().getConnectHandoff(state, error, req);
      return req;
    };

    it('says whose flow came back', async () => {
      store.set('organization:st-20', 'org-20');
      const req = await ask('st-20');
      // With a label for the attempt: a hash of the state, never the state.
      expect(req.featureActor).toEqual({
        organizationId: 'org-20',
        flow: expect.stringMatching(/^[a-f0-9]{16}$/),
      });
      expect(JSON.stringify(req.featureActor)).not.toContain('st-20');
      expect((await ask('st-20')).featureActor.flow).toBe(req.featureActor.flow);
      expect((await ask('st-21')).featureActor.flow).not.toBe(req.featureActor.flow);
      expect(req.featureOutcome).toBeUndefined();
    });

    it('says the phone app started it', async () => {
      store.set('organization:st-21', 'org-21');
      store.set('redirect:st-21', 'postra://integrations');
      const req = await ask('st-21');
      expect(req.featureActor).toMatchObject({
        organizationId: 'org-21',
        client: 'mobile',
      });
    });

    it('keeps the platform refusal as a code, not its description', async () => {
      store.set('organization:st-22', 'org-22');
      expect((await ask('st-22', 'access_denied')).featureOutcome).toEqual({
        outcome: 'rejected',
        code: 'access_denied',
      });
      const odd = await ask('st-22', 'User Denied: jane@example.com <b>');
      expect(odd.featureOutcome.code).toMatch(/^[a-z0-9_]{1,60}$/);
      expect(odd.featureOutcome.code).not.toContain('@');
    });

    it('says when the flow is unknown or has no state', async () => {
      expect((await ask('st-gone')).featureOutcome).toEqual({
        outcome: 'rejected',
        code: 'STATE_EXPIRED',
      });
      expect((await ask('')).featureOutcome).toEqual({
        outcome: 'rejected',
        code: 'NO_STATE',
      });
      // The tab the app left behind after it connected the channel.
      store.set('connected:st-23', '1');
      expect((await ask('st-23')).featureOutcome).toBeUndefined();
    });
  });

  it('does not consume the state - the POST still needs it', async () => {
    store.set('redirect:st-4', 'postra://integrations');
    await build().getConnectHandoff('st-4');
    expect(store.get('redirect:st-4')).toBe('postra://integrations');
  });
});
