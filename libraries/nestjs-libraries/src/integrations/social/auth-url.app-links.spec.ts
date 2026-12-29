import { InstagramStandaloneProvider } from './instagram.standalone.provider';
import { ThreadsProvider } from './threads.provider';

// On an iPhone the Instagram and Threads apps claim every address of their
// site except the ones their apple-app-site-association file excludes. The
// consent page is excluded as "/oauth/authorize/*", and without the last slash
// it does not match: the app opened and said "The profile you're looking for
// doesn't exist", so the channel could not be connected.
// The slash alone is not enough for someone already signed in there: see
// go.to.platform.ts in the frontend.
const EXCLUDED = '/oauth/authorize/';

describe('the consent page stays in the browser on an iPhone', () => {
  const env = process.env;

  beforeEach(() => {
    process.env = {
      ...env,
      FRONTEND_URL: 'https://app.example.com',
      INSTAGRAM_APP_ID: '111',
      THREADS_APP_ID: '222',
    };
  });

  afterEach(() => {
    process.env = env;
  });

  it.each([
    [
      'Instagram',
      () => new InstagramStandaloneProvider(),
      '111',
      'instagram-standalone',
    ],
    ['Threads', () => new ThreadsProvider(), '222', 'threads'],
  ])('%s', async (_name, provider, clientId, identifier) => {
    const { url, state } = await provider().generateAuthUrl();
    const address = new URL(url);

    expect(address.pathname).toBe(EXCLUDED);
    // The slash changes nothing else in the address.
    expect(address.searchParams.get('client_id')).toBe(clientId);
    expect(address.searchParams.get('state')).toBe(state);
    expect(address.searchParams.get('redirect_uri')).toBe(
      `https://app.example.com/integrations/social/${identifier}`
    );
  });
});
