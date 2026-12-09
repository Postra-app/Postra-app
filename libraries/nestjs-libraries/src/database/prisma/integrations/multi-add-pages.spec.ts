jest.mock('nostr-tools', () => ({
  getPublicKey: jest.fn(),
  Relay: class {},
  finalizeEvent: jest.fn(),
  SimplePool: class {},
}));
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(1),
  },
}));

import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';

// One Facebook, LinkedIn or Google Business login can manage several pages.
// Picking them one login at a time meant signing in again for every page;
// now the picker sends several and each is saved as its own channel.

const LOGIN = 'login-row';
const page = (id: string) => ({ id });

const build = ({
  live = [] as string[],
  unreadable = [] as string[],
  slots = 10,
  multiAdd = true,
} = {}) => {
  let copies = 0;
  const repository = {
    getIntegrationById: jest.fn(async (_org: string, id: string) => ({
      id,
      inBetweenSteps: true,
      providerIdentifier: 'facebook',
      internalId: 'person-1',
      rootInternalId: 'person-1',
      token: 'user-token',
    })),
    findLiveChannel: jest.fn(async (_org: string, _provider: string, id: string) =>
      live.includes(id) ? { id: `chan-${id}` } : null
    ),
    copyInBetweenIntegration: jest.fn(async () => ({ id: `copy-${++copies}` })),
    removeInBetweenIntegration: jest.fn(async () => ({ count: 1 })),
  };
  const provider = {
    multiAdd,
    pageRequiredToPost: true,
    fetchPageInformation: jest.fn(async (_token: string, data: { id: string }) =>
      unreadable.includes(data.id) ? { name: 'no id' } : { id: data.id }
    ),
  };
  const service = new IntegrationService(
    repository as any,
    {} as any,
    { getSocialIntegration: () => provider } as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );
  const saved: { row: string; page: string }[] = [];
  jest
    .spyOn(service, 'saveProviderPage')
    .mockImplementation(async (_org: string, row: string, data: any) => {
      if (unreadable.includes(data.id)) {
        throw new Error('unreadable');
      }
      saved.push({ row, page: data.id });
      return { success: true };
    });
  let left = slots;
  const canAddChannel = jest.fn(async () => left-- > 0);
  return { service, repository, saved, canAddChannel };
};

describe('saveProviderPages: several pages of one login', () => {
  it('saves every picked page as its own channel, the login row taking the first new one last', async () => {
    const { service, repository, saved } = build();
    const result = await service.saveProviderPages(
      'org-1',
      LOGIN,
      [page('p1'), page('p2'), page('p3')],
      async () => true
    );
    expect(result).toEqual({ success: true, saved: 3, failed: [] });
    expect(repository.copyInBetweenIntegration).toHaveBeenCalledTimes(2);
    expect(saved).toEqual([
      { row: 'copy-1', page: 'p2' },
      { row: 'copy-2', page: 'p3' },
      { row: LOGIN, page: 'p1' },
    ]);
  });

  it('a page that is already a channel is a reconnect and takes no slot', async () => {
    const { service, saved, canAddChannel } = build({ live: ['p1'], slots: 0 });
    const result = await service.saveProviderPages(
      'org-1',
      LOGIN,
      [page('p1'), page('p2')],
      canAddChannel
    );
    // The login row takes p2 (the new one), p1 goes through a copy without a slot.
    expect(result).toEqual({ success: true, saved: 2, failed: [] });
    expect(saved).toEqual([
      { row: 'copy-1', page: 'p1' },
      { row: LOGIN, page: 'p2' },
    ]);
    expect(canAddChannel).not.toHaveBeenCalled();
  });

  it('stops at the plan: a new page past the free slots is reported, the others stay saved', async () => {
    const { service, saved, repository, canAddChannel } = build({ slots: 1 });
    const result = await service.saveProviderPages(
      'org-1',
      LOGIN,
      [page('p1'), page('p2'), page('p3')],
      canAddChannel
    );
    expect(result.success).toBe(false);
    expect(result.failed).toEqual([
      { index: 2, error: 'The channel limit of your plan was reached' },
    ]);
    expect(saved.map((s) => s.page)).toEqual(['p2', 'p1']);
    expect(repository.copyInBetweenIntegration).toHaveBeenCalledTimes(1);
  });

  it('a page that fails drops its copy and leaves the others saved', async () => {
    const { service, saved, repository } = build({ unreadable: ['p2'] });
    const result = await service.saveProviderPages(
      'org-1',
      LOGIN,
      [page('p1'), page('p2'), page('p3')],
      async () => true
    );
    expect(result.failed).toEqual([{ index: 1, error: 'Could not add page' }]);
    expect(repository.removeInBetweenIntegration).toHaveBeenCalledWith('org-1', 'copy-1');
    expect(saved.map((s) => s.page)).toEqual(['p3', 'p1']);
  });

  it('the same page twice is saved once', async () => {
    const { service, saved } = build();
    await service.saveProviderPages('org-1', LOGIN, [page('p1'), page('p1')], async () => true);
    expect(saved).toEqual([{ row: LOGIN, page: 'p1' }]);
  });

  it('refuses a provider without multi-add, an empty list and more than 100 pages', async () => {
    await expect(
      build({ multiAdd: false }).service.saveProviderPages('org-1', LOGIN, [page('p1')], async () => true)
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      build().service.saveProviderPages('org-1', LOGIN, [], async () => true)
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      build().service.saveProviderPages(
        'org-1',
        LOGIN,
        Array.from({ length: 101 }, (_, i) => page(`p${i}`)),
        async () => true
      )
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('saveProviderPages: the plan slot is taken under the channel lock', () => {
  const { ioRedis } = jest.requireMock('@gitroom/nestjs-libraries/redis/redis.service');
  afterEach(() => {
    ioRedis.set.mockReset().mockResolvedValue('OK');
    ioRedis.del.mockReset().mockResolvedValue(1);
  });

  it('checks the limit and makes the copy while holding channels-enable, then lets go', async () => {
    const order: string[] = [];
    ioRedis.set.mockImplementation(async (key: string) => {
      order.push(`lock ${key}`);
      return 'OK';
    });
    ioRedis.del.mockImplementation(async (key: string) => {
      order.push(`unlock ${key}`);
      return 1;
    });
    const { service, repository } = build();
    repository.copyInBetweenIntegration.mockImplementation(async () => {
      order.push('copy');
      return { id: 'copy-1' };
    });
    await service.saveProviderPages('org-1', LOGIN, [page('p1'), page('p2')], async () => {
      order.push('check');
      return true;
    });
    expect(order).toEqual([
      'lock channels-enable:org-1',
      'check',
      'copy',
      'unlock channels-enable:org-1',
    ]);
  });

  it('another connection holding the lock: the new page is reported, no copy is made', async () => {
    ioRedis.set.mockResolvedValue(null);
    const { service, repository, saved } = build();
    const result = await service.saveProviderPages(
      'org-1',
      LOGIN,
      [page('p1'), page('p2')],
      async () => true
    );
    expect(result.failed).toEqual([
      { index: 1, error: 'Another channel is being connected. Please try again.' },
    ]);
    expect(repository.copyInBetweenIntegration).not.toHaveBeenCalled();
    expect(saved).toEqual([{ row: LOGIN, page: 'p1' }]);
  });

  it('says how many pages were saved', async () => {
    const { service } = build({ unreadable: ['p2'] });
    const result = await service.saveProviderPages(
      'org-1',
      LOGIN,
      [page('p1'), page('p2')],
      async () => true
    );
    expect(result.saved).toBe(1);
  });
});

describe('saveProviderPage: a page without an id', () => {
  it('is refused instead of being saved as internal id "undefined"', async () => {
    const repository = {
      getIntegrationById: jest.fn(async () => ({
        id: 'row',
        inBetweenSteps: true,
        providerIdentifier: 'linkedin-page',
        token: 't',
      })),
      updateIntegration: jest.fn(),
      findActiveByProviderIdentifier: jest.fn(async () => null),
    };
    const provider = { fetchPageInformation: jest.fn(async () => ({ name: 'Org' })) };
    const service = new IntegrationService(
      repository as any,
      {} as any,
      { getSocialIntegration: () => provider } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
    await expect(service.saveProviderPage('org-1', 'row', { id: 'x' })).rejects.toMatchObject({
      status: 400,
      message: 'This page could not be loaded, please try again',
    });
    expect(repository.updateIntegration).not.toHaveBeenCalled();
  });
});
