import { Reflector } from '@nestjs/core';
import { Throttle, ThrottlerException } from '@nestjs/throttler';
import {
  clientIpFromForwardedFor,
  isCopilotMetadataQuery,
  ThrottlerBehindProxyGuard,
  WorksWithoutRequestCounter,
} from './throttler.provider';

// X-Forwarded-For is append-only: each hop adds what it saw. Behind exactly one
// trusted proxy the tail is the proxy's own observation and everything before it
// is attacker-controlled. Reading the head let a caller spoof a fresh throttle
// bucket per request.
describe('clientIpFromForwardedFor', () => {
  it('takes the proxy observation, not the value the client supplied', () => {
    expect(clientIpFromForwardedFor('10.9.9.1, 203.0.113.77')).toBe('203.0.113.77');
    expect(clientIpFromForwardedFor('evil, 1.1.1.1, 203.0.113.77')).toBe('203.0.113.77');
  });

  it('handles a single hop and stray whitespace', () => {
    expect(clientIpFromForwardedFor('203.0.113.77')).toBe('203.0.113.77');
    expect(clientIpFromForwardedFor('  203.0.113.77  ')).toBe('203.0.113.77');
  });

  it('returns empty so the caller can fall back to the socket address', () => {
    expect(clientIpFromForwardedFor(undefined)).toBe('');
    expect(clientIpFromForwardedFor('')).toBe('');
    expect(clientIpFromForwardedFor(' , , ')).toBe('');
  });
});

// The page-load metadata query skips the AI limit; nothing that can reach a
// model may pass for it.
describe('isCopilotMetadataQuery', () => {
  it('is the info request CopilotKit sends on page load', () => {
    expect(isCopilotMetadataQuery({ method: 'info' })).toBe(true);
  });

  it('is not a run, a suggestion or a connect, whatever else the body says', () => {
    expect(isCopilotMetadataQuery({ method: 'agent/run', params: { agentId: 'default' } })).toBe(false);
    expect(isCopilotMetadataQuery({ method: 'agent/suggest', operationName: 'availableAgents' })).toBe(false);
    expect(isCopilotMetadataQuery({ method: 'agent/connect' })).toBe(false);
  });

  it('is not the GraphQL body of CopilotKit 1.10, nor an empty body', () => {
    expect(
      isCopilotMetadataQuery({ operationName: 'availableAgents', query: 'query availableAgents { availableAgents { agents { name } } }' })
    ).toBe(false);
    expect(isCopilotMetadataQuery(undefined)).toBe(false);
    expect(isCopilotMetadataQuery(null)).toBe(false);
  });
});

// Redis was stopped on staging (drill 2026-12-25): the database was fine, and
// a signed-in customer's "Save" was still answered 500, because the request
// could not be counted.
describe('a route whose requests cannot be counted', () => {
  class Routes {
    @Throttle({ default: { ttl: 300_000, limit: 120 } })
    @WorksWithoutRequestCounter()
    save() {
      return undefined;
    }

    @Throttle({ default: { ttl: 300_000, limit: 10 } })
    generate() {
      return undefined;
    }
  }
  const away = new Error('Connection is closed.');
  const guardWith = (increment: jest.Mock) =>
    new ThrottlerBehindProxyGuard(
      { throttlers: [{ ttl: 3_600_000, limit: 90 }] },
      { increment } as any,
      new Reflector()
    );
  const request = (handler: () => void) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ url: '/posts', method: 'POST', body: {}, headers: {}, org: { id: 'o1' } }),
        getResponse: () => ({ header: jest.fn() }),
      }),
      getHandler: () => handler,
      getClass: () => Routes,
    } as any);
  let error: jest.SpyInstance;
  beforeEach(() => {
    error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => error.mockRestore());

  it('saving a post goes through uncounted, and the log says so', async () => {
    const guard = guardWith(jest.fn().mockRejectedValue(away));
    await expect(guard.canActivate(request(Routes.prototype.save))).resolves.toBe(true);
    expect(error.mock.calls.flat().join(' ')).toContain('POST /posts is let through uncounted');
  });

  it('a route that costs money stays refused', async () => {
    const guard = guardWith(jest.fn().mockRejectedValue(away));
    await expect(guard.canActivate(request(Routes.prototype.generate))).rejects.toBe(away);
  });

  it('the limit still holds on a saving route when the counter answers', async () => {
    const over = jest.fn().mockResolvedValue({ totalHits: 121, timeToExpire: 60, isBlocked: true, timeToBlockExpire: 60 });
    await expect(guardWith(over).canActivate(request(Routes.prototype.save))).rejects.toBeInstanceOf(ThrottlerException);
    const under = jest.fn().mockResolvedValue({ totalHits: 1, timeToExpire: 300, isBlocked: false, timeToBlockExpire: 0 });
    await expect(guardWith(under).canActivate(request(Routes.prototype.save))).resolves.toBe(true);
    expect(under).toHaveBeenCalledTimes(1);
  });
});
