jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { sanitize: (v: string) => v },
}));
jest.mock('nostr-tools', () => ({
  getPublicKey: jest.fn(),
  Relay: class {},
  finalizeEvent: jest.fn(),
  SimplePool: class {},
}));
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { set: async () => 'OK', del: async () => 1, get: async (): Promise<null> => null },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AuthService } = require('./auth.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AuthService: AuthChecker } = require('@gitroom/helpers/auth/auth.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { CreateOrgUserDto } = require('@gitroom/nestjs-libraries/dtos/auth/create.org.user.dto');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { plainToInstance } = require('class-transformer');

// A sign-up through an offer link (?offer=<code>) carries the code to the
// new organisation, and the plan goes on when the account becomes active:
// at once for a provider sign-in, at the activation link for a password.

const CODE = 'a1b2c3d4e5f6a1b2c3d4e5f6';
const EMAIL = 'office@example.com';

const service = (users: Record<string, any> = {}, activeAtSignUp = false) => {
  const s = Object.create(AuthService.prototype);
  const created: any[] = [];
  const offered: string[] = [];
  Object.assign(s, {
    _organizationService: {
      getCount: async () => 4,
      createOrgAndUser: async (body: { email: string }) => {
        created.push(body);
        return {
          id: 'org-new',
          users: [{ user: { id: 'user-new', email: body.email, activated: activeAtSignUp } }],
        };
      },
      getOrgsByUserId: async (userId: string) => [
        { id: `team-of-${userId}`, users: [{ role: 'USER', disabled: false }] },
        { id: `org-of-${userId}`, users: [{ role: 'SUPERADMIN', disabled: false }] },
      ],
    },
    _subscriptionService: {
      hasPendingGrant: async () => false,
      applyPendingGrant: async () => false,
      applySignupOffer: async (orgId: string) => {
        offered.push(orgId);
        return true;
      },
      describeSignupOffer: async (code: string) =>
        code === CODE ? { plan: 'Business', months: 3, expiresAt: new Date('2027-01-08') } : null,
    },
    _userService: {
      getUserByEmail: async (email: string) => users[email] ?? null,
      getUserById: async (id: string) => Object.values(users).find((u: any) => u.id === id) ?? null,
      getUserByNormalizedEmail: async (): Promise<null> => null,
      getUserByProvider: async (): Promise<null> => null,
      activateUser: async (id: string) => {
        const u: any = Object.values(users).find((x: any) => x.id === id);
        if (u) u.activated = true;
        return u;
      },
      updatePassword: async () => 1,
      activateWithoutPassword: async () => 1,
    },
    _providerManager: {
      getProvider: () => ({
        getToken: async () => 'access',
        getUser: async () => ({ id: 'g-1', email: EMAIL, verified: true }),
      }),
    },
    _emailService: { sendEmailSync: async () => true, sendEmail: async () => true },
    _track: async (): Promise<void> => undefined,
    jwt: async () => 'session',
  });
  return { s, created, offered };
};

const form = (extra: Record<string, unknown> = {}) =>
  plainToInstance(CreateOrgUserDto, {
    email: EMAIL,
    password: 'long-enough-password',
    company: 'Example Agency Ltd',
    termsAccepted: true,
    ...extra,
  });

describe('a sign-up through an offer link', () => {
  const before = process.env.DISABLE_REGISTRATION;
  beforeAll(() => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
    process.env.DISABLE_REGISTRATION = 'false';
  });
  afterAll(() => {
    process.env.DISABLE_REGISTRATION = before;
  });

  it('the form keeps the code of the link, cleaned like a campaign label', () => {
    expect(form({ signupOffer: ` ${CODE.toUpperCase()} ` }).signupOffer).toBe(CODE);
    expect(form({ signupOffer: 'https://example.com/?a=1' }).signupOffer).toBeUndefined();
  });

  it('with a password: the code is stored with the new organisation and the plan waits for activation', async () => {
    const { s, created, offered } = service();
    await s.routeAuth('LOCAL', form({ signupOffer: CODE }), '1.2.3.4', 'ua');
    expect(created[0].signupOffer).toBe(CODE);
    expect(offered).toEqual([]);
  });

  it('with a password: the activation link puts the plan on the own organisation', async () => {
    const users = { [EMAIL]: { id: 'u1', email: EMAIL, activated: false } };
    const { s, offered } = service(users);
    const code = AuthChecker.signJWT({ id: 'u1', email: EMAIL, activated: false, purpose: 'activate' });
    await s.activateAndChoosePassword(code, '');
    expect(offered).toEqual(['org-of-u1']);
  });

  it('the activation link opened again on an active account asks again for a plan that did not arrive', async () => {
    const users = { [EMAIL]: { id: 'u5', email: EMAIL, activated: true } };
    const { s, offered } = service(users);
    const code = AuthChecker.signJWT({ id: 'u5', email: EMAIL, activated: false, purpose: 'activate' });
    await s.activate(code, '');
    expect(offered).toEqual(['org-of-u5']);
  });

  it('accounts active from the start (no email provider) get the plan at sign-up', async () => {
    const { s, offered } = service({}, true);
    await s.routeAuth('LOCAL', form({ signupOffer: CODE }), '1.2.3.4', 'ua');
    expect(offered).toEqual(['org-new']);
  });

  it('through a provider: the code reaches the new organisation and the plan goes on at once', async () => {
    const { s, created, offered } = service();
    await s.loginOrRegisterProvider(
      'GOOGLE',
      { providerToken: 'tok', company: 'Example Agency Ltd', termsAccepted: true, signupOffer: CODE } as any,
      '1.2.3.4',
      'ua'
    );
    expect(created[0].signupOffer).toBe(CODE);
    expect(offered).toEqual(['org-new']);
  });

  it('the sign-up page can ask what a code gives', async () => {
    const { s } = service();
    await expect(s.describeOffer(CODE)).resolves.toMatchObject({ plan: 'Business', months: 3 });
    await expect(s.describeOffer('ffffffffffffffffffffffff')).resolves.toBeNull();
  });
});
