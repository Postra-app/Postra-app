// Boot stages with time and RSS, as in the backend (the start that hangs
// before Nest logs anything). writeSync: a hung loop never flushes async writes.
import { writeSync } from 'fs';
const bootStep = (step: string) =>
  writeSync(
    1,
    `[boot] ${new Date().toISOString()} ${step} rss=${Math.round(
      process.memoryUsage().rss / 1e6
    )}MB\n`
  );
bootStep('start');
// Before everything else, Sentry included: tracing instruments the libraries
// as they are loaded. Does nothing without OTEL_TRACES_ENDPOINT.
import { initializeTracing } from '@gitroom/nestjs-libraries/tracing/initialize.tracing';
initializeTracing('orchestrator');
bootStep('tracing initialised');
import { initializeSentry } from '@gitroom/nestjs-libraries/sentry/initialize.sentry';
bootStep('sentry imported');
initializeSentry('orchestrator', true);
bootStep('sentry initialised');
import 'source-map-support/register';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
dayjs.extend(utc);

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '@gitroom/orchestrator/app.module';
import { WORKER_EXIT_MS } from '@gitroom/nestjs-libraries/temporal/worker.drain';
bootStep('app module imported');
import * as dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');

import { Runtime } from '@temporalio/worker';
import { TemporalWorkerManagerService } from 'nestjs-temporal-core';
import { temporalWorkers } from '@gitroom/nestjs-libraries/temporal/temporal.module';
import { exitAfterDrain } from '@gitroom/orchestrator/shutdown';

// Temporal SDK (worker) Prometheus metrics — workflow success/failure, activity
// retries, schedule-to-start latency, task-queue backlog. This is the core
// product signal ("are posts going out, on time?"). Must run before the worker
// is created; nestjs-temporal-core does not install a Runtime itself, so this
// one wins (no "already installed" clash). Bound to 0.0.0.0 = docker-net only,
// not published to host/ALB; Alloy scrapes app:9464. See observability.md 1.2.
Runtime.install({
  telemetryOptions: {
    metrics: {
      prometheus: { bindAddress: '0.0.0.0:9464' },
    },
  },
});
bootStep('temporal runtime installed');

async function bootstrap() {
  bootStep('nest create');
  const app = await NestFactory.create(AppModule);
  // Not enableShutdownHooks: it closes the Temporal connection before the
  // workers have drained (shutdown.ts). The deadline sits past the workers'
  // own shutdownForceTime (temporal.module.ts) and under pm2's kill_timeout
  // (ecosystem.config.cjs); the numbers are in worker.drain.ts.
  const manager = app.get(TemporalWorkerManagerService);
  exitAfterDrain(
    () => app.close(),
    () =>
      temporalWorkers('', [])
        .map((w) => manager.getWorker(w.taskQueue))
        .filter((w) => !!w),
    WORKER_EXIT_MS
  );
  const port = process.env.ORCHESTRATOR_PORT || 3002;
  await app.listen(port);
  Logger.log(`Orchestrator health check listening on port ${port}`, 'Bootstrap');
}


bootstrap();
