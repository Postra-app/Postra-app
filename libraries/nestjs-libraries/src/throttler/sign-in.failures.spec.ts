const counts = new Map<string, number>();
const expiring = new Set<string>();
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: async (k: string) => (counts.has(k) ? String(counts.get(k)) : null),
    incr: async (k: string) => {
      counts.set(k, (counts.get(k) || 0) + 1);
      return counts.get(k);
    },
    decr: async (k: string) => {
      counts.set(k, (counts.get(k) || 0) - 1);
      return counts.get(k);
    },
    del: async (k: string) => counts.delete(k),
    expire: async (k: string) => expiring.add(k),
    ttl: async (k: string) => (!counts.has(k) ? -2 : expiring.has(k) ? 600 : -1),
  },
}));

import { EventEmitter } from 'events';
import { Reflector } from '@nestjs/core';
import { AuthController } from '@gitroom/backend/api/routes/auth.controller';
import { ThrottlerBehindProxyGuard } from './throttler.provider';
import { MAX_FAILED_SIGN_INS } from './sign-in.failures';

jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));

type Route = 'login' | 'googleNative' | 'appleNative' | 'activateSignIn';

// Through the real guard and the real controller's metadata.
const enter = async (route: Route, ip = '203.0.113.7') => {
  const guard = new ThrottlerBehindProxyGuard({ throttlers: [] } as never, {} as never, new Reflector());
  const response = Object.assign(new EventEmitter(), {
    statusCode: 200,
    locals: {} as Record<string, unknown>,
    setHeader: jest.fn(),
  });
  const allowed = guard.canActivate({
    getHandler: () => AuthController.prototype[route],
    getClass: () => AuthController,
    switchToHttp: () => ({
      getRequest: () => ({ method: 'POST', url: `/auth/${route}`, body: {}, headers: { 'x-forwarded-for': ip } }),
      getResponse: () => response,
    }),
  } as never);
  const result = await allowed.catch((e: { getStatus: () => number }) => e.getStatus());
  return { result, response };
};

const signIn = async (route: Route, answer: number, ip?: string) => {
  const { result, response } = await enter(route, ip);
  if (result === true) {
    response.statusCode = answer;
    response.emit('finish');
    await new Promise(setImmediate);
  }
  return { result, response };
};

const failures = () => counts.get('signin_failures:ip_203.0.113.7') ?? 0;

describe('signing in from one address', () => {
  beforeEach(() => {
    counts.clear();
    expiring.clear();
  });

  it.each<Route>(['login', 'googleNative', 'appleNative', 'activateSignIn'])(
    '%s: the right details never count',
    async (route) => {
      for (let i = 0; i < 100; i++) expect((await signIn(route, 200)).result).toBe(true);
      expect(failures()).toBe(0);
    }
  );

  it('refuses after thirty failures over every way of signing in, and says for how long', async () => {
    const routes: Route[] = ['login', 'googleNative', 'appleNative', 'activateSignIn'];
    for (let i = 0; i < MAX_FAILED_SIGN_INS; i++) expect((await signIn(routes[i % 4], 400)).result).toBe(true);
    const { result, response } = await signIn('login', 200);
    expect(result).toBe(429);
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '600');
    expect(failures()).toBe(MAX_FAILED_SIGN_INS);
    expect((await signIn('login', 200, '203.0.113.8')).result).toBe(true);
  });

  it('a count left without an expiry gets one at the next failure', async () => {
    counts.set('signin_failures:ip_203.0.113.7', 3);
    await signIn('login', 400);
    expect(expiring.has('signin_failures:ip_203.0.113.7')).toBe(true);
  });

  it('our own error and the account lock are not the person failing', async () => {
    await signIn('login', 500);
    await signIn('activateSignIn', 429);
    expect(failures()).toBe(0);
  });

  it('a hundred sent at the same moment: thirty get through', async () => {
    const answers = await Promise.all(Array.from({ length: 100 }, () => enter('login')));
    expect(answers.filter(({ result }) => result === true)).toHaveLength(MAX_FAILED_SIGN_INS);
  });

  it('a used activation link counts, although it is answered 200', async () => {
    const controller = Object.assign(Object.create(AuthController.prototype), {
      _authService: { activateWithPassword: async () => false },
    });
    const { response } = await enter('activateSignIn');
    const answer = Object.assign(response, { status: () => answer, json: () => answer });
    await controller.activateSignIn('code', 'password', '', answer, '203.0.113.7', 'jest');
    response.emit('finish');
    await new Promise(setImmediate);
    expect(failures()).toBe(1);
  });

  it('the window ending while a sign-in runs leaves nothing below zero', async () => {
    const { response } = await enter('login');
    counts.clear();
    response.emit('finish');
    await new Promise(setImmediate);
    expect(counts.size).toBe(0);
  });
});
