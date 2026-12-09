jest.mock('nostr-tools', () => ({
  getPublicKey: jest.fn(),
  Relay: class {},
  finalizeEvent: jest.fn(),
  SimplePool: class {},
}));
jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { sanitize: (v: string) => v },
}));

const store = new Map<string, string>();
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    del: jest.fn(async (k: string) => (store.delete(k) ? 1 : 0)),
  },
}));

import { NoAuthIntegrationsController } from './no.auth.integrations.controller';

// An invitee (a client of the customer, signed out) picks the pages of the
// login they just made. When none of the picked pages could be saved, the
// picker stays open with the reason; the right to pick again must stay too,
// or the second try is a 403.
const build = (result: { success: boolean; saved: number; failed: unknown[] }) => {
  const integrations = { saveProviderPages: jest.fn(async () => result), saveProviderPage: jest.fn() };
  const controller = new NoAuthIntegrationsController(
    {} as any,
    integrations as any,
    {} as any,
    { getOrgById: jest.fn(async () => ({ id: 'org-1', createdAt: new Date() })) } as any,
    {} as any,
    { canAddChannel: jest.fn(async () => true) } as any
  );
  return { controller, integrations };
};

beforeEach(() => {
  store.clear();
  store.set('invited-page:st', 'login-1');
  store.set('organization:st', 'org-1');
});

it('nothing saved: the invitee can choose again', async () => {
  const { controller } = build({ success: false, saved: 0, failed: [{ index: 0, error: 'x' }] });
  await controller.saveProviderPage('login-1', { state: 'st', pages: [{ page: 'a' }] });
  expect(store.get('invited-page:st')).toBe('login-1');
  await controller.saveProviderPage('login-1', { state: 'st', pages: [{ page: 'a' }] });
});

it('a page saved: the invite is used up', async () => {
  const { controller } = build({ success: false, saved: 1, failed: [{ index: 1, error: 'x' }] });
  await controller.saveProviderPage('login-1', { state: 'st', pages: [{ page: 'a' }, { page: 'b' }] });
  expect(store.has('invited-page:st')).toBe(false);
});
