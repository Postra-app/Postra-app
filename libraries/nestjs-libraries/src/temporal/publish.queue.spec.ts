jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));

import { socialIntegrationList } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { temporalWorkers } from './temporal.module';
import { isPublishQueue, publishQueueOf } from './publish.queue';

// Temporal accepts an activity for any queue name and waits for a worker
// that never comes. A post sent to "post" stayed scheduled with no error.
describe('publish queues', () => {
  it('a channel publishes on its platform, up to the first dash', () => {
    expect(publishQueueOf('instagram')).toBe('instagram');
    expect(publishQueueOf('instagram-standalone')).toBe('instagram');
    expect(publishQueueOf('linkedin-page')).toBe('linkedin');
  });

  it('only a platform is a publish queue', () => {
    expect(isPublishQueue('facebook')).toBe(true);
    expect(isPublishQueue('post')).toBe(false);
    expect(isPublishQueue('main')).toBe(false);
    expect(isPublishQueue('')).toBe(false);
  });

  it('every platform publishes on a queue a worker reads', () => {
    const read = temporalWorkers('workflows', []).map((w) => w.taskQueue);
    for (const provider of socialIntegrationList) {
      const queue = publishQueueOf(provider.identifier);
      expect(isPublishQueue(queue)).toBe(true);
      expect(read).toContain(queue);
    }
  });
});
