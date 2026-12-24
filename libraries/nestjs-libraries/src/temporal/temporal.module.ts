import { TemporalModule, WorkerDefinition } from 'nestjs-temporal-core';
import { socialIntegrationList } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import {
  temporalClientTracing,
  temporalWorkerTracing,
} from '@gitroom/nestjs-libraries/tracing/temporal.tracing';
import {
  WORKER_DRAIN_MS,
  WORKER_FORCE_MS,
} from '@gitroom/nestjs-libraries/temporal/worker.drain';

// Sends the mails of every organisation's queue (send.email.workflow). Each
// queue pauses between its own mails, but nothing paused between queues: this
// is the limit for all of them together, kept by the Temporal server across
// instances, so that many queues at once stay under what a mail provider
// accepts per second.
export const EMAIL_TASK_QUEUE = 'email';
const EMAILS_PER_SECOND = 10;

// One worker per task queue: 'main', 'email', plus one per provider.
export const temporalWorkers = (
  path: string,
  activityClasses: any[]
): WorkerDefinition[] =>
  [
    { identifier: 'main', maxConcurrentJob: undefined },
    { identifier: EMAIL_TASK_QUEUE, maxConcurrentJob: undefined },
    ...socialIntegrationList,
  ]
    .filter((f) => f.identifier.indexOf('-') === -1)
    .map((integration) => ({
      taskQueue: integration.identifier.split('-')[0],
      // Every workflow starts on 'main' (startChild inherits it); the provider
      // queues only ever run activities (proxyActivities in post.workflow). A
      // worker given workflowsPath bundles the workflows itself and keeps its
      // own workflow thread, so ~25 provider workers held ~25 copies: 1.6 GB
      // RSS for the orchestrator. Activity-only workers for them.
      ...(integration.identifier === 'main' ? { workflowsPath: path } : {}),
      activityClasses,
      autoStart: true,
      workerOptions: {
        // Nothing unless tracing runs; the workflow interceptors only on
        // the worker that runs workflows.
        ...temporalWorkerTracing(integration.identifier === 'main'),
        // markPublishing (temporal.heartbeat.ts) must reach the server
        // within a second; the 60 s default could hold it back long
        // enough for a dying worker to take it along.
        maxHeartbeatThrottleInterval: '1 second',
        // On SIGTERM (deploy, instance replaced) a worker stops polling and
        // lets its activities finish, a post being published included
        // (worker.drain.ts). Only what still runs after that is asked to
        // cancel, and then the SDK gives up and the process exits
        // (orchestrator shutdown.ts). Activities cut off there are retried
        // by another instance; markPublishing guards a post against going
        // out twice.
        shutdownGraceTime: WORKER_DRAIN_MS,
        shutdownForceTime: WORKER_FORCE_MS,
        ...(integration.identifier === EMAIL_TASK_QUEUE
          ? { maxTaskQueueActivitiesPerSecond: EMAILS_PER_SECOND }
          : {}),
        ...(integration.maxConcurrentJob
          ? {
              maxConcurrentActivityTaskExecutions:
                integration.maxConcurrentJob,
            }
          : {}),
      },
    }));

export const getTemporalModule = (
  isWorkers: boolean,
  path?: string,
  activityClasses?: any[]
) => {
  const clientTracing = temporalClientTracing();
  return TemporalModule.register({
    isGlobal: true,
    connection: {
      address: process.env.TEMPORAL_ADDRESS || 'localhost:7233',
      ...process.env.TEMPORAL_TLS === 'true' ? {tls: true} : {},
      ...process.env.TEMPORAL_API_KEY ? {apiKey: process.env.TEMPORAL_API_KEY} : {},
      namespace: process.env.TEMPORAL_NAMESPACE || 'default',
      ...(clientTracing ? { interceptors: clientTracing } : {}),
    },
    taskQueue: 'main',
    logLevel: 'error',
    ...(isWorkers
      ? { workers: temporalWorkers(path!, activityClasses!) }
      : {}),
  });
};
