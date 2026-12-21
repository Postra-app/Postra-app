/**
 * @jest-environment jsdom
 */
import { rememberConsentReturn, takeConsentReturn } from './consent.return';

// A workspace without a plan is sent from the consent screen to choose one,
// and brought back to the consent screen once the plan is confirmed.
describe('coming back to the consent screen after choosing a plan', () => {
  const consent = '/oauth/authorize?response_type=code&client_id=abc&state=s';

  beforeEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState({}, '', consent);
  });

  it('returns the consent screen once', () => {
    rememberConsentReturn(1_000);
    expect(takeConsentReturn(2_000)).toBe(consent);
    expect(takeConsentReturn(3_000)).toBeUndefined();
  });

  it('forgets a consent screen older than an hour', () => {
    rememberConsentReturn(0);
    expect(takeConsentReturn(60 * 60 * 1000 + 1)).toBeUndefined();
  });

  it('remembers nothing outside the consent screen', () => {
    window.history.replaceState({}, '', '/launches');
    rememberConsentReturn(1_000);
    expect(takeConsentReturn(2_000)).toBeUndefined();
  });

  it('does not send the browser anywhere else', () => {
    window.sessionStorage.setItem(
      'postra-consent-return',
      JSON.stringify({
        url: 'https://evil.example/oauth/authorize?x',
        at: 1_000,
      })
    );
    expect(takeConsentReturn(2_000)).toBeUndefined();
    window.sessionStorage.setItem('postra-consent-return', 'not json');
    expect(takeConsentReturn(2_000)).toBeUndefined();
  });
});
