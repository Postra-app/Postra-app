jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({
  IntegrationManager: class {},
}));
jest.mock('@gitroom/nestjs-libraries/database/prisma/integrations/integration.service', () => ({
  IntegrationService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: { incr: jest.fn(async () => 1), expire: jest.fn(), get: jest.fn(async (): Promise<null> => null) },
}));

import { LinkedinProvider } from './linkedin.provider';
import { LinkedinPageProvider } from './linkedin.page.provider';

// LinkedIn serves a Marketing API version for a year: 202601 is sunset on
// 15 January 2027, and every call still sending it would then be refused.
// Both providers send the one version kept in LINKEDIN_API_VERSION.
const sent = () => {
  const versions: string[] = [];
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    const headers = (init?.headers || {}) as Record<string, string>;
    const version = Object.entries(headers).find(([k]) => k.toLowerCase() === 'linkedin-version')?.[1];
    if (version) versions.push(version);
    return new Response(JSON.stringify({ elements: [] }), { status: 200 });
  }) as any;
  return versions;
};

describe('the LinkedIn API version', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('a profile channel sends 202611', async () => {
    const versions = sent();
    await new LinkedinProvider().mention('token', { query: 'postra' });
    expect(versions).toEqual(['202611']);
  });

  it('a Page channel sends 202611', async () => {
    const versions = sent();
    await new LinkedinPageProvider().postAnalytics('117', 'token', 'urn:li:share:1', 7);
    expect(versions.length).toBeGreaterThan(0);
    expect(new Set(versions)).toEqual(new Set(['202611']));
  });
});
