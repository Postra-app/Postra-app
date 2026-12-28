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
const store = new Map<string, string>();
const del = jest.fn(async (...keys: string[]) => {
  keys.forEach((key) => store.delete(key));
  return keys.length;
});
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { del: (...keys: string[]) => del(...keys) },
}));

import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';

// A channel that needed reconnecting answered with no analytics, and that
// empty answer was kept: after the reconnect the page stayed empty for an
// hour (six for a LinkedIn Page).

const service = () =>
  new IntegrationService(
    {
      findActiveByProviderIdentifier: async (): Promise<null> => null,
      createOrUpdateIntegration: async () => ({ id: 'ch-1' }),
    } as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    { record: jest.fn() } as any
  );

const connect = (s: any) =>
  s.createOrUpdateIntegration(
    undefined, false, 'org-1', 'Page', undefined, 'social', 'page-1', 'linkedin-page', 'token'
  );

beforeEach(() => {
  store.clear();
  for (const days of [7, 30, 90]) {
    store.set(`integration:org-1:ch-1:${days}`, '[]');
    store.set(`integration:org-1:ch-2:${days}`, '[1]');
  }
});

it('connecting a channel forgets its stored analytics, and only its own', async () => {
  await expect(connect(service())).resolves.toEqual({ id: 'ch-1' });
  expect([...store.keys()].sort()).toEqual([
    'integration:org-1:ch-2:30',
    'integration:org-1:ch-2:7',
    'integration:org-1:ch-2:90',
  ]);
});

it('a Redis failure does not undo the connection', async () => {
  del.mockRejectedValueOnce(new Error('redis down'));
  await expect(connect(service())).resolves.toEqual({ id: 'ch-1' });
});
