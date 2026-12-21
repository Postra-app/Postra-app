import { OAuthAuthorizedController } from '@gitroom/backend/api/routes/oauth.controller';

// 21 XII 2026: a person signed up while connecting Claude, so the workspace
// had no plan. The approval went through, the assistant got a token, and
// every call was then refused as "invalid_token". An approval for a workspace
// without a plan is refused here, with what to do, before any token exists.
describe('approving an app for a workspace without a plan', () => {
  const app = {
    id: 'app_1',
    clientId: 'client_1',
    redirectUrl: 'https://claude.ai/api/mcp/auth_callback',
    dynamic: true,
  };
  let codes = 0;
  const controller = new OAuthAuthorizedController({
    validateAuthorizationRequest: async () => app,
    redirectTarget: () => app.redirectUrl,
    createAuthorizationCode: async () => {
      codes++;
      return 'code_1';
    },
  } as never);
  const body = (orgId: string) =>
    ({
      client_id: app.clientId,
      state: 's',
      action: 'approve',
      redirect_uri: app.redirectUrl,
      code_challenge: 'c'.repeat(43),
      code_challenge_method: 'S256',
      organization_id: orgId,
    } as never);
  const user = { id: 'user_1' } as never;
  const before = process.env.STRIPE_PUBLISHABLE_KEY;

  beforeEach(() => {
    codes = 0;
    process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_x';
  });
  afterAll(() => {
    if (before === undefined) delete process.env.STRIPE_PUBLISHABLE_KEY;
    else process.env.STRIPE_PUBLISHABLE_KEY = before;
  });

  it('refuses without a plan, says what to do, and makes no code', async () => {
    const org = { id: 'org_1', subscription: null } as never;
    const err = await controller
      .approveOrDeny(body('org_1'), user, org)
      .catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(err.message).toBe(
      'This workspace has no plan yet. Choose a plan, then connect again.'
    );
    expect(codes).toBe(0);
  });

  it('approves a workspace on a plan or a trial', async () => {
    const org = {
      id: 'org_1',
      subscription: { subscriptionTier: 'STANDARD' },
    } as never;
    const answer = await controller.approveOrDeny(body('org_1'), user, org);
    expect(new URL(answer.redirect).searchParams.get('code')).toBe('code_1');
    expect(codes).toBe(1);
  });

  it('still lets a workspace without a plan say no', async () => {
    const org = { id: 'org_1', subscription: null } as never;
    const answer = await controller.approveOrDeny(
      { ...(body('org_1') as object), action: 'deny' } as never,
      user,
      org
    );
    expect(new URL(answer.redirect).searchParams.get('error')).toBe(
      'access_denied'
    );
  });

  it('a Postra without billing (self-hosted) approves as before', async () => {
    delete process.env.STRIPE_PUBLISHABLE_KEY;
    const org = { id: 'org_1', subscription: null } as never;
    const answer = await controller.approveOrDeny(body('org_1'), user, org);
    expect(new URL(answer.redirect).searchParams.get('code')).toBe('code_1');
  });
});
