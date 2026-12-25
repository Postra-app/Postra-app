process.env.JWT_SECRET = 'test-secret';
process.env.FRONTEND_URL = 'https://app.postra.co.uk';
process.env.NOT_SECURED = '';

import { createServer, AddressInfo, Socket } from 'net';
import { Pool } from 'pg';
import { HttpException } from '@nestjs/common';
import {
  AuthMiddleware,
  isInfrastructureFailure,
} from '@gitroom/backend/services/auth/auth.middleware';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { HttpForbiddenException } from '@gitroom/nestjs-libraries/services/exception.filter';

// A database that refused while a valid session was being checked answered
// 401 and cleared the cookie: a restart or failover of RDS signed every active
// customer out at once. The session is fine;
// the server is not — 503, and the cookie stays.
const run = async (auth: string, getUserById: jest.Mock) => {
  const middleware = new AuthMiddleware(
    { getOrgsByUserId: jest.fn(), updateApiKey: jest.fn() } as any,
    { getUserById, touchLastOnline: jest.fn() } as any
  );
  const req: any = {
    headers: { auth },
    cookies: {},
    path: '/user/self',
    url: '/user/self',
    method: 'GET',
    ip: '203.0.113.7',
  };
  return middleware.use(req, { cookie: jest.fn(), header: jest.fn() } as any, jest.fn()).then(
    (): undefined => undefined,
    (e: unknown) => e
  );
};

describe('session check when the database fails', () => {
  // The shapes Prisma throws when the database does not answer.
  const unreachable = Object.assign(new Error("Can't reach database server"), {
    name: 'PrismaClientInitializationError',
    errorCode: 'P1001',
  });
  const poolDry = Object.assign(new Error('Timed out fetching a new connection from the connection pool'), {
    name: 'PrismaClientKnownRequestError',
    code: 'P2024',
  });

  it.each([
    ['unreachable', unreachable],
    ['pool run dry', poolDry],
  ])('answers 503, not the sign-out answer, when the database is %s', async (_, failure) => {
    const error = await run(
      AuthService.signJWT({ id: 'user-1', tokenVersion: 0 } as any),
      jest.fn().mockRejectedValue(failure)
    );
    expect(error).toBeInstanceOf(HttpException);
    expect(error).not.toBeInstanceOf(HttpForbiddenException);
    expect((error as HttpException).getStatus()).toBe(503);
  });

  // Any other fault stays the sign-out it was: a bug of ours must not leave a
  // customer on "Can't load Postra" for good.
  it('still signs out on an error that is not the database being away', async () => {
    const error = await run(
      AuthService.signJWT({ id: 'user-1', tokenVersion: 0 } as any),
      jest.fn().mockRejectedValue(new TypeError('Cannot read properties of undefined'))
    );
    expect(error).toBeInstanceOf(HttpForbiddenException);
  });

  // Every organisation disabled (seats cut after a downgrade): this went
  // through a TypeError on `setOrg`; it must stay a sign-out, not a 503.
  it('signs out a member whose every organisation is disabled', async () => {
    const middleware = new AuthMiddleware(
      {
        getOrgsByUserId: jest.fn().mockResolvedValue([{ id: 'o1', users: [{ disabled: true }] }]),
        updateApiKey: jest.fn(),
      } as any,
      {
        getUserById: jest.fn().mockResolvedValue({ id: 'user-1', activated: true, tokenVersion: 0 }),
        touchLastOnline: jest.fn(),
      } as any
    );
    const req: any = {
      headers: { auth: AuthService.signJWT({ id: 'user-1', tokenVersion: 0 } as any) },
      cookies: {},
      path: '/user/self',
      url: '/user/self',
      method: 'GET',
      ip: '203.0.113.7',
    };
    const error = await middleware
      .use(req, { cookie: jest.fn(), header: jest.fn() } as any, jest.fn())
      .then((): undefined => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(HttpForbiddenException);
  });

  it('still signs out a token that does not verify', async () => {
    const getUserById = jest.fn().mockRejectedValue(new Error('down'));
    const error = await run('not-a-jwt', getUserById);
    expect(error).toBeInstanceOf(HttpForbiddenException);
    expect(getUserById).not.toHaveBeenCalled();
  });

  it('still signs out a user that no longer exists', async () => {
    const error = await run(
      AuthService.signJWT({ id: 'gone', tokenVersion: 0 } as any),
      jest.fn().mockResolvedValue(null)
    );
    expect(error).toBeInstanceOf(HttpForbiddenException);
  });
});

// The database host that does not answer at all: a stopped or lost instance,
// a zone that is gone. Prisma 7 reaches Postgres through node-postgres, which
// reports this as a plain Error without a code. It was not recognised, and
// with the staging database stopped every signed-in customer was answered 401
// and sent to the sign-in page (drill 2026-12-25).
describe('session check when the database host does not answer', () => {
  // Its own user id: the tests above leave user-1 in the session cache, and a
  // cached user never reaches the database.
  // A host that takes the connection and never says a word, and the error
  // the installed driver really throws for it.
  const silentHost = async () => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
      port: (server.address() as AddressInfo).port,
      close: async () => {
        sockets.forEach((socket) => socket.destroy());
        await new Promise((resolve) => server.close(resolve));
      },
    };
  };
  const errorFrom = async (pool: Pool) => {
    const error = await pool.query('select 1').then(
      (): undefined => undefined,
      (e: unknown) => e
    );
    await pool.end().catch((): undefined => undefined);
    return error;
  };

  it('the driver\'s own error for a host that does not answer is a database outage: 503, the session stays', async () => {
    const host = await silentHost();
    const failure = await errorFrom(
      new Pool({ host: '127.0.0.1', port: host.port, user: 'u', password: 'p', database: 'd', connectionTimeoutMillis: 300 })
    );
    await host.close();
    expect(failure).toBeInstanceOf(Error);
    expect((failure as { code?: string }).code).toBeUndefined();
    expect(isInfrastructureFailure(failure)).toBe(true);

    const error = await run(
      AuthService.signJWT({ id: 'user-in-outage', tokenVersion: 0 } as any),
      jest.fn().mockRejectedValue(failure)
    );
    expect(error).not.toBeInstanceOf(HttpForbiddenException);
    expect((error as HttpException).getStatus()).toBe(503);
  });

  it('the driver\'s own error for a connection cut in the middle is a database outage too', async () => {
    const server = createServer((socket) => {
      socket.on('error', () => undefined);
      socket.once('data', () => socket.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const failure = await errorFrom(
      new Pool({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, user: 'u', password: 'p', database: 'd', connectionTimeoutMillis: 2000 })
    );
    await new Promise((resolve) => server.close(resolve));
    expect(isInfrastructureFailure(failure)).toBe(true);
  });

  it.each([
    ['the pool waited too long for a connection', new Error('timeout exceeded when trying to connect')],
    ['Postgres is starting up', Object.assign(new Error('the database system is starting up'), { code: '57P03' })],
    ['Postgres is shutting down', Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' })],
    [
      'the adapter says the connection was closed',
      Object.assign(new Error('Invalid `prisma.user.findFirst()` invocation'), {
        name: 'PrismaClientKnownRequestError',
        code: 'P2010',
        meta: { driverAdapterError: { name: 'DriverAdapterError', cause: { kind: 'ConnectionClosed' } } },
      }),
    ],
    [
      'the adapter passes on "starting up" from Postgres',
      Object.assign(new Error('Invalid `prisma.user.findFirst()` invocation'), {
        name: 'PrismaClientKnownRequestError',
        code: 'P2010',
        meta: { driverAdapterError: { name: 'DriverAdapterError', cause: { kind: 'postgres', code: '57P03' } } },
      }),
    ],
  ])('answers 503 when %s', async (_, failure) => {
    const error = await run(
      AuthService.signJWT({ id: 'user-in-outage', tokenVersion: 0 } as any),
      jest.fn().mockRejectedValue(failure)
    );
    expect(error).not.toBeInstanceOf(HttpForbiddenException);
    expect((error as HttpException).getStatus()).toBe(503);
  });

  // A query that Postgres refused for its own reasons is a fault of ours, not
  // an outage: it stays the sign-out it was.
  it('a query error from a healthy database is not an outage', () => {
    const refused = Object.assign(new Error('Invalid `prisma.user.findFirst()` invocation'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2010',
      meta: { driverAdapterError: { name: 'DriverAdapterError', cause: { kind: 'postgres', code: '42703' } } },
    });
    expect(isInfrastructureFailure(refused)).toBe(false);
    expect(isInfrastructureFailure(new Error('Connection is fine, the code is not'))).toBe(false);
  });
});
