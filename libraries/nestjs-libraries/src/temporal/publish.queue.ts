import { socialIntegrationList } from '@gitroom/nestjs-libraries/integrations/integration.manager';

// The task queue a channel's publish activities run on: the platform's
// identifier up to the first dash ('linkedin-page' publishes on 'linkedin').
export const publishQueueOf = (providerIdentifier: string) =>
  String(providerIdentifier || '')
    .split('-')[0]
    .toLowerCase();

// Whether a worker listens on that queue (temporal.module.ts starts one per
// platform without a dash). An activity sent to any other name is accepted by
// Temporal and never picked up: the post stays "scheduled" with no error.
export const isPublishQueue = (queue: string) =>
  socialIntegrationList.some(
    (p) => p.identifier.indexOf('-') === -1 && p.identifier === queue
  );
