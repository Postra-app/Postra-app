import { consentRedirect } from './consent.redirect';

describe('where the OAuth consent screen may send the browser', () => {
  it('goes to web callbacks and app schemes', () => {
    for (const ok of [
      'https://claude.ai/api/mcp/auth_callback?code=abc&state=1',
      'http://localhost:6274/oauth/callback?code=abc',
      'cursor://anysphere.cursor-mcp/oauth/callback?code=abc',
    ]) {
      expect(consentRedirect(ok)).toBe(ok);
    }
  });

  it('never runs an address on our page', () => {
    for (const bad of [
      'javascript:443/alert(document.domain)//?code=abc&state=1',
      'JavaScript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'blob:https://app.postra.co.uk/x',
      'about:blank',
      'not a url',
      '',
      undefined,
    ]) {
      expect(consentRedirect(bad)).toBeNull();
    }
  });
});
