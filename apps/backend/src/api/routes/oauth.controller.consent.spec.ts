import { OAuthController } from '@gitroom/backend/api/routes/oauth.controller';

// GET /oauth/authorize is read by anyone who has a client id, before any
// sign-in: it gives the consent screen what it shows and nothing else.
describe('what the consent screen is told about an app', () => {
  const app = {
    id: 'app_1',
    organizationId: 'org_1',
    name: 'Example',
    description: 'An example app',
    clientId: 'pca_example',
    clientSecret: 'stored-secret',
    redirectUrl: 'https://example.test/callback',
    dynamic: false,
    picture: { id: 'media_1', path: 'https://cdn.example.test/p.png', organizationId: 'org_1' },
  };
  const controller = new OAuthController({
    validateAuthorizationRequest: async () => app,
    redirectTarget: () => app.redirectUrl,
  } as never);
  const query = {
    client_id: app.clientId,
    redirect_uri: app.redirectUrl,
    code_challenge: 'c'.repeat(43),
    code_challenge_method: 'S256',
  } as never;

  it('gets the path of the picture, not the media row', async () => {
    const answer = await controller.authorize(query);
    expect(answer.app.picture).toEqual({ path: 'https://cdn.example.test/p.png' });
    expect(JSON.stringify(answer)).not.toMatch(/media_1|org_1|stored-secret/);
  });

  it('gets no picture when the app has none', async () => {
    app.picture = null as never;
    expect((await controller.authorize(query)).app.picture).toBeNull();
  });
});
