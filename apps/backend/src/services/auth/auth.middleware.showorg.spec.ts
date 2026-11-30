process.env.JWT_SECRET = 'test-secret';
process.env.FRONTEND_URL = 'https://app.postra.pl';
process.env.NOT_SECURED = '';

import { AuthMiddleware } from '@gitroom/backend/services/auth/auth.middleware';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { bustAuthContextCache } from '@gitroom/nestjs-libraries/redis/auth-context.cache';

// A user in two organizations switched in the mobile app and kept
// seeing the previous one's channels and posts. The app picks the organization
// with the `showorg` header, but its native HTTP client also stores the
// year-long `showorg` cookie set by /user/change-org — and the middleware read
// the cookie first. Measured on production 2026-09-24: cookie A + header B
// returned organization A.

const user = {
  id: 'user-1',
  email: 'agency@example.com',
  isSuperAdmin: false,
  activated: true,
  tokenVersion: 1,
  password: 'hash',
};

const org = (id: string) => ({
  id,
  name: id,
  apiKey: 'key',
  users: [{ userId: 'user-1', disabled: false, role: 'SUPERADMIN' }],
});

let orgs: any[] = [];
beforeEach(async () => {
  orgs = [org('org-a'), org('org-b')];
  // The middleware caches the user's organizations; each case sets its own.
  // del, not flushall: CI runs without Redis on MockRedis.
  await bustAuthContextCache(user.id);
});

const build = () =>
  new AuthMiddleware(
    {
      getOrgsByUserId: jest.fn().mockImplementation(async () => orgs),
      updateApiKey: jest.fn(),
    } as any,
    {
      getUserById: jest.fn().mockResolvedValue({ ...user }),
      touchLastOnline: jest.fn().mockResolvedValue(undefined),
    } as any
  );

const run = async (header?: string, cookie?: string) => {
  const req: any = {
    headers: {
      auth: AuthService.signJWT({ ...user, password: undefined }),
      ...(header ? { showorg: header } : {}),
    },
    cookies: cookie ? { showorg: cookie } : {},
    path: '/integrations/list',
    url: '/integrations/list',
    ip: '203.0.113.7',
  };
  await build().use(req, { cookie: jest.fn(), header: jest.fn() } as any, jest.fn());
  return req.org?.id;
};

describe('which organization a request is served from', () => {
  it('the header wins over a stale cookie - the mobile app case', async () => {
    expect(await run('org-b', 'org-a')).toBe('org-b');
  });

  it('the cookie alone still selects it - the browser case', async () => {
    expect(await run(undefined, 'org-b')).toBe('org-b');
  });

  it('the header alone selects it', async () => {
    expect(await run('org-b')).toBe('org-b');
  });

  it('a header naming someone else\'s organization does not beat a valid cookie', async () => {
    expect(await run('org-elsewhere', 'org-b')).toBe('org-b');
  });

  it('with nothing valid it falls back to the first organization', async () => {
    expect(await run('org-elsewhere', 'org-nowhere')).toBe('org-a');
  });

  // Upstream 5f6008bba: without a header or cookie (first request after
  // sign-in), an invited member landed in their own empty organization when
  // it happened to be first, instead of the paid one they were invited to.
  it('with nothing valid it prefers an organization with a subscription', async () => {
    orgs = [org('org-a'), { ...org('org-b'), subscription: { subscriptionTier: 'PRO' } }];
    expect(await run()).toBe('org-b');
  });
});

// Upstream cb40ba13a: a browser whose `showorg` cookie names an organization
// the person was removed from ran every request in another of their
// organizations, while the page still showed the old one, so a post or a
// channel could land in the wrong place. The browser sends the cookie alone
// (it is HttpOnly); the mobile app and server-side page loads send the header,
// which keeps the fallback until the app handles the refusal.
const runFull = async (path: string, header?: string, cookie?: string) => {
  const req: any = {
    headers: {
      auth: AuthService.signJWT({ ...user, password: undefined }),
      ...(header ? { showorg: header } : {}),
    },
    cookies: cookie ? { showorg: cookie } : {},
    path,
    url: path,
    ip: '203.0.113.7',
  };
  const res: any = {
    cookie: jest.fn(),
    header: jest.fn(),
    status: jest.fn().mockReturnThis(),
    send: jest.fn(),
  };
  const next = jest.fn();
  await build().use(req, res, next);
  return { req, res, next };
};

describe('a browser whose selected organization is gone', () => {
  it('is refused with 403 and told to reload, not served from another one', async () => {
    const { req, res, next } = await runFull('/posts', undefined, 'org-gone');
    expect(next).not.toHaveBeenCalled();
    expect(req.org).toBeUndefined();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.header).toHaveBeenCalledWith('reload', 'true');
  });

  it('gets the cookie cleared, so the reload lands in the default one', async () => {
    const { res } = await runFull('/posts', undefined, 'org-gone');
    const cleared = res.cookie.mock.calls.filter(
      ([name, value, options]: any[]) =>
        name === 'showorg' && value === '' && options.expires?.getTime() === 0
    );
    // Host-only, the way /user/change-org sets it.
    expect(cleared.some(([, , options]: any[]) => !options.domain && options.path === '/')).toBe(true);
  });

  it('is not signed out', async () => {
    const { res } = await runFull('/posts', undefined, 'org-gone');
    expect(res.header).not.toHaveBeenCalledWith('logout', 'true');
    expect(res.cookie.mock.calls.some(([name]: any[]) => name === 'auth')).toBe(false);
  });

  it('a disabled membership counts as gone', async () => {
    orgs = [org('org-a'), { ...org('org-b'), users: [{ userId: 'user-1', disabled: true, role: 'USER' }] }];
    const { res, next } = await runFull('/posts', undefined, 'org-b');
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it.each(['/user/change-org', '/user/join-org'])(
    'can still pick a new organization at %s',
    async (path) => {
      const { req, next } = await runFull(path, undefined, 'org-gone');
      expect(next).toHaveBeenCalled();
      expect(req.org.id).toBe('org-a');
    }
  );

  it('the header (app, server-side page load) keeps the fallback for now', async () => {
    const { req, next } = await runFull('/posts', 'org-gone', 'org-gone');
    expect(next).toHaveBeenCalled();
    expect(req.org.id).toBe('org-a');
  });

  it('a valid cookie is served as before', async () => {
    const { req, next } = await runFull('/posts', undefined, 'org-b');
    expect(next).toHaveBeenCalled();
    expect(req.org.id).toBe('org-b');
  });
});
