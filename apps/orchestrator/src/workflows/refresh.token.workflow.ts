import { patched, proxyActivities, sleep } from '@temporalio/workflow';
import { IntegrationsActivity } from '@gitroom/orchestrator/activities/integrations.activity';

const {
  getIntegrationsById,
  refreshToken,
  getTokenExpiration,
  refreshTokenOfChannel,
} = proxyActivities<IntegrationsActivity>({
  startToCloseTimeout: '10 minute',
  retry: {
    maximumAttempts: 3,
    backoffCoefficient: 1,
    initialInterval: '2 minutes',
  },
});

// The stored expiry of a scheduled channel is two days before the platform's
// (58 of 60 days), so a refresh that failed on an outage still has time.
// 36 hourly tries stay well inside that margin.
const RETRY_EVERY = 60 * 60 * 1000;
const RETRIES = 36;

// Temporal's history keeps every input and output of an activity, and this
// workflow used to pass the whole channel, tokens included, between them. A run
// from before the change replays what it recorded and takes the new way from
// its next step.
const byId = () => patched('refresh-by-id');

const dueAt = async (integrationId: string, organizationId: string) => {
  if (byId()) {
    return getTokenExpiration(integrationId, organizationId);
  }
  const integration = await getIntegrationsById(integrationId, organizationId);
  return !integration ||
    integration.deletedAt ||
    integration.inBetweenSteps ||
    integration.refreshNeeded
    ? null
    : { expiresAt: integration.tokenExpiration, integration };
};

export async function refreshTokenWorkflow({
  organizationId,
  integrationId,
}: {
  integrationId: string;
  organizationId: string;
}) {
  let retries = 0;
  while (true) {
    const due = await dueAt(integrationId, organizationId);
    if (!due) {
      return false;
    }

    const today = new Date();
    const endDate = new Date(due.expiresAt);

    const minMax = Math.max(0, endDate.getTime() - today.getTime());
    if (minMax) {
      retries = 0;
      await sleep(minMax as number);
    } else {
      // Already due: the last refresh failed without marking the channel
      // (an outage at the platform), or it was due when the run started.
      // Returning here left the channel with nothing watching it.
      if (retries >= RETRIES) {
        return false;
      }
      retries++;
      await sleep(RETRY_EVERY);
    }

    // while we were sleeping, the integration might have been deleted
    const channel = await dueAt(integrationId, organizationId);
    if (!channel) {
      return false;
    }

    if ('integration' in channel) {
      await refreshToken(channel.integration);
    } else {
      await refreshTokenOfChannel(integrationId, organizationId);
    }
  }
}
