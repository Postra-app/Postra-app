jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({
  IntegrationManager: class {},
}));
jest.mock('@gitroom/nestjs-libraries/database/prisma/integrations/integration.service', () => ({
  IntegrationService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { incr: jest.fn(async () => 1), expire: jest.fn(), get: jest.fn(async (): Promise<null> => null) },
}));
jest.mock('@gitroom/helpers/utils/timer', () => ({ timer: async () => undefined }));

import { LinkedinPageProvider } from './linkedin.page.provider';

// The automatic reply under a LinkedIn Page post went out with the escaping
// LinkedIn wants in a post and shows as it is in a comment: a link read
// "utm\\_source" and did not open.
describe('LinkedIn Page automatic reply', () => {
  it.each([
    ['Read https://postra.co.uk/?utm_source=x (free) #tips'],
    ['<p>Read https://postra.co.uk/?utm_source=x (free) #tips</p>'],
  ])('sends plain text: %s', async (post) => {
    const provider = new LinkedinPageProvider();
    const sent: string[] = [];
    jest.spyOn(provider, 'fetch').mockImplementation(async (_url: string, options: any) => {
      if (options.method === 'POST') sent.push(JSON.parse(options.body).message.text);
      return { json: async () => ({ likesSummary: { totalLikes: 5 } }) } as Response;
    });
    await expect(
      provider.autoPlugPost({ internalId: '117', token: 't' } as any, 'urn:li:share:1', { likesAmount: '1', post })
    ).resolves.toBe(true);
    expect(sent).toEqual(['Read https://postra.co.uk/?utm_source=x (free) #tips']);
  });
});
