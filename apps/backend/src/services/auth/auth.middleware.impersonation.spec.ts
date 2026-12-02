process.env.JWT_SECRET = 'test-secret';
process.env.FRONTEND_URL = 'https://app.postra.pl';
process.env.NOT_SECURED = '';

import { AuthMiddleware } from '@gitroom/backend/services/auth/auth.middleware';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { currentAuditActor } from '@gitroom/nestjs-libraries/database/prisma/audit/audit.actor';
import { IMPERSONATE_MAX_AGE_MS } from '@gitroom/backend/services/auth/impersonate.cookie';

// The impersonation branch set isSuperAdmin = true on the *target*,
// so every `user.isSuperAdmin` gate in the product kept opening while the
// identity behind the request was the customer's. grant-admin, add-subscription
// and the debug export all worked from inside such a session, and every audit
// row it produced named the customer.

const admin = {
  id: 'admin-1',
  email: 'admin@postra.pl',
  isSuperAdmin: true,
  activated: true,
  tokenVersion: 1,
  password: 'hash',
};

const customer = {
  id: 'customer-9',
  email: 'customer@example.com',
  isSuperAdmin: false,
  activated: true,
  tokenVersion: 1,
  password: 'hash',
};

const customerOrg = {
  id: 'org-9',
  name: 'Acme',
  users: [{ id: 'uo-1', userId: 'customer-9', role: 'SUPERADMIN', disabled: false }],
  apiKey: 'key',
  subscription: null as any,
};

const build = (target: any) => {
  const organizationService = {
    getUserOrg: jest.fn().mockResolvedValue(target),
    getOrgsByUserId: jest.fn().mockResolvedValue([
      {
        id: 'org-1',
        name: 'Postra',
        apiKey: 'key',
        users: [{ userId: 'admin-1', disabled: false, role: 'SUPERADMIN' }],
      },
    ]),
    updateApiKey: jest.fn(),
  };
  const userService = {
    getUserById: jest.fn().mockResolvedValue({ ...admin }),
    touchLastOnline: jest.fn().mockResolvedValue(undefined),
  };
  return {
    middleware: new AuthMiddleware(
      organizationService as any,
      userService as any
    ),
    organizationService,
  };
};

const request = (path: string) => ({
  headers: { 'user-agent': 'Chrome/140', 'x-forwarded-for': '203.0.113.7' },
  cookies: {
    // An administrator who has done the second step (admin-mfa.ts).
    auth: AuthService.signJWT({ ...admin, password: undefined, mfa: Math.floor(Date.now() / 1000) }),
    impersonate: 'uo-1',
  },
  path,
  url: path,
  ip: '203.0.113.7',
});

const response = () => ({ cookie: jest.fn(), header: jest.fn() });

const impersonatedTarget = { user: { ...customer }, organization: { ...customerOrg } };

describe('a session that is impersonating', () => {
  it('carries the target permissions, not the admin ones', async () => {
    const { middleware } = build(impersonatedTarget);
    const req: any = request('/posts');
    await middleware.use(req, response() as any, jest.fn());

    expect(req.user.id).toBe('customer-9');
    expect(req.user.isSuperAdmin).toBe(false);
  });

  it('still says who is really behind the request', async () => {
    const { middleware } = build(impersonatedTarget);
    const req: any = request('/posts');
    await middleware.use(req, response() as any, jest.fn());

    expect(req.impersonatedBy).toBe('admin-1');
  });

  it('puts the real admin and the target into the audit actor', async () => {
    const { middleware } = build(impersonatedTarget);
    const seen: any[] = [];
    await middleware.use(request('/posts') as any, response() as any, () =>
      seen.push(currentAuditActor())
    );

    expect(seen[0]).toEqual(
      expect.objectContaining({
        userId: 'admin-1',
        impersonatedUserId: 'customer-9',
        ip: '203.0.113.7',
        userAgent: 'Chrome/140',
      })
    );
  });

  it('cannot reach the admin surface', async () => {
    const { middleware } = build(impersonatedTarget);
    const next = jest.fn();

    await expect(
      middleware.use(request('/admin/users') as any, response() as any, next)
    ).rejects.toThrow();
    expect(next).not.toHaveBeenCalled();
  });

  it('is refused there with a 403, not logged out of the admin account', async () => {
    // HttpForbiddenException is caught by the global filter, which clears the
    // auth cookie and answers 401. Opening /admin in a stale tab would then end
    // the admin's own session, on an account whose password they may not have.
    const { middleware } = build(impersonatedTarget);

    try {
      await middleware.use(
        request('/admin/users') as any,
        response() as any,
        jest.fn()
      );
      fail('should have been refused');
    } catch (e: any) {
      expect(e.getStatus()).toBe(403);
      expect(e.constructor.name).not.toBe('HttpForbiddenException');
    }
  });

  it('still clears the session when the token itself is bad', async () => {
    const { middleware } = build(impersonatedTarget);
    const req: any = request('/posts');
    req.cookies.auth = 'not-a-jwt';

    try {
      await middleware.use(req, response() as any, jest.fn());
      fail('should have been refused');
    } catch (e: any) {
      expect(e.constructor.name).toBe('HttpForbiddenException');
    }
  });

  it('cannot comp a subscription to the org it is wearing', async () => {
    const { middleware } = build(impersonatedTarget);
    const next = jest.fn();

    await expect(
      middleware.use(
        request('/billing/add-subscription') as any,
        response() as any,
        next
      )
    ).rejects.toThrow();
    expect(next).not.toHaveBeenCalled();
  });

  // The customer's own "delete my account" ran as them - their
  // organisations, channels, posts and media gone for good, and the
  // confirmation mail in their inbox - on an admin's click.
  it("cannot delete the account it is wearing", async () => {
    const { middleware } = build(impersonatedTarget);
    const next = jest.fn();

    await expect(
      middleware.use(request('/user/delete') as any, response() as any, next)
    ).rejects.toMatchObject({ status: 403 });
    expect(next).not.toHaveBeenCalled();
  });

  // An admin looking at a customer's account could charge their card or
  // change their plan in their name, and rotate the keys their integrations
  // use. Refunds and cancellations go through the admin panel, which is
  // audited. Changing the period in the plan preview (prorate) stays open.
  it.each([
    '/billing/finish-trial',
    '/billing/subscribe',
    '/billing/cancel',
    '/billing/apply-discount',
    '/billing/portal',
    '/billing/embedded',
    '/billing/start-trial',
    '/billing/apple/offer',
    '/billing/apple/transaction',
    '/user/api-key/rotate',
    '/user/oauth-app/rotate-secret',
  ])('cannot reach %s, which moves money or keys', async (path) => {
    const { middleware } = build(impersonatedTarget);
    const next = jest.fn();
    await expect(
      middleware.use(request(path) as any, response() as any, next)
    ).rejects.toMatchObject({ status: 403 });
    expect(next).not.toHaveBeenCalled();
  });

  it('can still preview a plan change (prorate)', async () => {
    const { middleware } = build(impersonatedTarget);
    const next = jest.fn();
    await middleware.use(request('/billing/prorate') as any, response() as any, next);
    expect(next).toHaveBeenCalled();
  });

  // The router matches /User/delete as /user/delete.
  it.each(['/User/delete', '/USER/DELETE', '/Settings/transfer-ownership/u2', '/Billing/add-subscription'])(
    'cannot reach %s by spelling it in another case',
    async (path) => {
      const { middleware } = build(impersonatedTarget);
      const next = jest.fn();
      await expect(
        middleware.use(request(path) as any, response() as any, next)
      ).rejects.toMatchObject({ status: 403 });
      expect(next).not.toHaveBeenCalled();
    }
  );

  it('renews its own window on activity instead of running for a year', async () => {
    const { middleware } = build(impersonatedTarget);
    const res = response();
    await middleware.use(request('/posts') as any, res as any, jest.fn());

    // The renewal, not the expiry of a domain-wide leftover.
    const [name, value, options] = res.cookie.mock.calls.find(
      ([, v]: [string, string]) => v
    );
    expect(name).toBe('impersonate');
    expect(value).toBe('uo-1');
    expect(options.maxAge).toBe(IMPERSONATE_MAX_AGE_MS);
    expect(IMPERSONATE_MAX_AGE_MS).toBeLessThan(60 * 60 * 1000);
  });
});

// Upstream cb40ba13a: when the impersonated membership no longer exists, the
// request ran as the admin, in the admin's own organization, while the page
// still showed the customer's. It is refused instead, the cookie is cleared
// and the app reloads into the admin's own account.
describe('a target the impersonation must not resolve to', () => {
  const fullResponse = () => ({
    cookie: jest.fn(),
    header: jest.fn(),
    status: jest.fn().mockReturnThis(),
    send: jest.fn(),
  });

  it('is refused with 403 and a reload, not served as the admin', async () => {
    const { middleware } = build(null);
    const req: any = request('/posts');
    const res = fullResponse();
    const next = jest.fn();
    await middleware.use(req, res as any, next);

    expect(next).not.toHaveBeenCalled();
    expect(req.user).toBeUndefined();
    expect(req.org).toBeUndefined();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.header).toHaveBeenCalledWith('reload', 'true');
  });

  it('clears the impersonation, not the admin session', async () => {
    const { middleware } = build(null);
    const res = fullResponse();
    await middleware.use(request('/posts') as any, res as any, jest.fn());

    const names = res.cookie.mock.calls.map(([name]: any[]) => name);
    expect(names).toContain('impersonate');
    expect(names).not.toContain('auth');
    expect(res.header).not.toHaveBeenCalledWith('logout', 'true');
  });
});

describe('an ordinary session', () => {
  it('is its own actor, with no target attached', async () => {
    const { middleware } = build(null);
    const req: any = request('/posts');
    req.cookies.impersonate = undefined;

    const seen: any[] = [];
    await middleware.use(req, response() as any, () =>
      seen.push(currentAuditActor())
    );

    expect(req.user.id).toBe('admin-1');
    expect(seen[0].userId).toBe('admin-1');
    expect(seen[0].impersonatedUserId).toBeUndefined();
  });
});

// Only the actions on the audit list were recorded, so an admin
// impersonating a customer could delete a post or a webhook and the trail
// showed just the start and the stop of the impersonation.
describe('changes made while impersonating', () => {
  const run = async (method: string, path: string) => {
    const { organizationService } = build(impersonatedTarget);
    const record = jest.fn();
    const middleware = new AuthMiddleware(
      organizationService as any,
      { getUserById: jest.fn().mockResolvedValue({ ...admin }), touchLastOnline: jest.fn() } as any,
      { record } as any
    );
    const req: any = { ...request(path), method };
    await middleware.use(req, response() as any, jest.fn());
    return record;
  };

  it('are recorded with the method and path', async () => {
    const record = await run('DELETE', '/posts/group-1');
    expect(record).toHaveBeenCalledWith({
      action: 'admin.impersonated.request',
      metadata: { method: 'DELETE', path: '/posts/group-1' },
    });
  });

  it('reads are not', async () => {
    expect(await run('GET', '/posts')).not.toHaveBeenCalled();
  });
});
