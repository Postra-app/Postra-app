jest.mock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: jest.fn(async (key: string) =>
      key.startsWith('linkedin-page:api-refusals:') ? '2' : '381'
    ),
  },
}));

import { register } from 'prom-client';
import {
  LINKEDIN_PAGE_CALLS_METRIC,
  LINKEDIN_PAGE_REFUSALS_METRIC,
} from '@gitroom/nestjs-libraries/integrations/linkedin-pages.usage';
import './metrics';

// The scrape reports the shared Redis counts: the day's calls to see the
// volume, and LinkedIn's refusals (429), which the alert reads.
it('reports today’s LinkedIn Pages API calls on /metrics', async () => {
  const text = await register.getSingleMetricAsString(LINKEDIN_PAGE_CALLS_METRIC);
  expect(text).toContain(`${LINKEDIN_PAGE_CALLS_METRIC} 381`);
});

it('reports today’s LinkedIn Pages refusals (429) on /metrics', async () => {
  const text = await register.getSingleMetricAsString(LINKEDIN_PAGE_REFUSALS_METRIC);
  expect(text).toContain(`${LINKEDIN_PAGE_REFUSALS_METRIC} 2`);
});
