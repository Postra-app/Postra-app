import { AuthController } from './auth.controller';

// Somebody whose account is in Polish signs in on a browser that has no
// language yet. Signing in with a password opened it in Polish; Google did not.
const signedIn = { jwt: 'jwt', addedOrg: false, userId: 'u-1', language: 'pl' };

const controller = () =>
  new AuthController(
    {
      getOrgFromCookie: (): false => false,
      routeAuth: async () => signedIn,
      checkExists: async () => ({ jwt: 'jwt', language: 'pl' }),
    } as any,
    { hasProvider: () => true } as any,
    { record: (): void => undefined } as any,
    {} as any
  );

const answer = () => {
  const cookies: Record<string, string> = {};
  const response: any = { cookies };
  for (const name of ['status', 'type', 'header', 'clearCookie', 'send', 'json']) {
    response[name] = () => response;
  }
  response.cookie = (name: string, value: string) => {
    cookies[name] = value;
    return response;
  };
  return response;
};

const ways: [string, (c: AuthController, req: any, res: any) => Promise<unknown>][] = [
  ['a password', (c, req, res) => c.login(req, { provider: 'LOCAL' } as any, res, 'ip', 'ua')],
  ['the sign-up form', (c, req, res) => c.register(req, { provider: 'GOOGLE' } as any, res, 'ip', 'ua')],
  ['Google', (c, req, res) => c.oauthExists(req, 'code', undefined, 'state', 'GOOGLE', res)],
];

describe.each(ways)('signing in with %s', (_name, signIn) => {
  it('opens a new browser in the language of the account', async () => {
    const response = answer();
    await signIn(controller(), { headers: {}, cookies: {} }, response);
    expect(response.cookies.i18next).toBe('pl');
  });

  it('keeps the language picked in this browser', async () => {
    const response = answer();
    await signIn(controller(), { headers: {}, cookies: { i18next: 'en' } }, response);
    expect(response.cookies.i18next).toBeUndefined();
  });
});
