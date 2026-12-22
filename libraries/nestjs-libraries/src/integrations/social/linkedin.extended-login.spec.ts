/**
 * LinkedIn shows "Continue with Google", "Sign in with Apple" and passkey
 * sign-in on its authorization page only on desktop and in Android browsers,
 * unless the request carries `enable_extended_login=true`:
 * https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow
 *
 * Without it, someone on an iPhone who signs in to LinkedIn with Google or
 * Apple is asked for a LinkedIn password they never set.
 */
import { LinkedinProvider } from './linkedin.provider';
import { LinkedinPageProvider } from './linkedin.page.provider';

describe('LinkedIn authorization address', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://app.example.test';
    process.env.LINKEDIN_CLIENT_ID = 'personal-client';
    process.env.LINKEDIN_PAGE_CLIENT_ID = 'page-client';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it.each([
    ['personal profile', () => new LinkedinProvider(), 'personal-client', 'linkedin'],
    ['company page', () => new LinkedinPageProvider(), 'page-client', 'linkedin-page'],
  ])('%s: asks for the extended sign-in options', async (_name, make, clientId, path) => {
    const { url, state } = await make().generateAuthUrl();
    const parsed = new URL(url);

    expect(parsed.origin + parsed.pathname).toBe(
      'https://www.linkedin.com/oauth/v2/authorization'
    );
    expect(parsed.searchParams.get('enable_extended_login')).toBe('true');
    // The rest of the request is unchanged.
    expect(parsed.searchParams.get('response_type')).toBe('code');
    expect(parsed.searchParams.get('client_id')).toBe(clientId);
    expect(parsed.searchParams.get('redirect_uri')).toBe(
      `https://app.example.test/integrations/social/${path}`
    );
    expect(parsed.searchParams.get('state')).toBe(state);
    expect(parsed.searchParams.get('scope')).toBeTruthy();
  });
});
