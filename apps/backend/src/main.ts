// Boot stages with time and RSS, for the start that hangs before Nest's first
// log line: the last [boot] line before a
// hang names the step. writeSync because a hung event loop never flushes an
// async write to the pm2 pipe.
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
initializeTracing('backend');
bootStep('tracing initialised');
import { initializeSentry } from '@gitroom/nestjs-libraries/sentry/initialize.sentry';
bootStep('sentry imported');
initializeSentry('backend', true);
bootStep('sentry initialised');
import { responseCompression } from './stream.compression';

import { loadSwagger } from '@gitroom/helpers/swagger/load.swagger';
import { json, text } from 'express';
import { Runtime } from '@temporalio/worker';
bootStep('temporal worker imported');
Runtime.install({ shutdownSignals: [] });
bootStep('temporal runtime installed');

process.env.TZ = 'UTC';

import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { Logger, ValidationPipe } from '@nestjs/common';
import { validationPipeOptions } from '@gitroom/backend/validation.pipe.options';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
bootStep('app module imported');

import {
  PermissionDeniedExceptionFilter,
  SubscriptionExceptionFilter,
} from '@gitroom/backend/services/auth/permissions/subscription.exception';
import { PostValidationExceptionFilter } from '@gitroom/backend/api/routes/posts.validation.exception';
import { AiUnavailableExceptionFilter } from '@gitroom/backend/api/routes/ai.unavailable.exception';
import { StripeErrorExceptionFilter } from '@gitroom/backend/api/routes/stripe.error.exception';
import { HttpExceptionFilter } from '@gitroom/nestjs-libraries/services/exception.filter';
import { ConfigurationChecker } from '@gitroom/helpers/configuration/configuration.checker';
import { startMcp } from '@gitroom/nestjs-libraries/chat/start.mcp';
import { SecretsUpgradeService } from '@gitroom/nestjs-libraries/database/prisma/secrets/secrets-upgrade.service';
import { startMetricsServer } from './metrics/metrics';
import { failBoot } from './boot.failed';
import { assertNotSecuredOnlyOverHttp } from './not.secured.guard';
import { ownOrigins, sameOriginGuard } from './same.origin.guard';

async function start() {
  assertNotSecuredOnlyOverHttp();
  bootStep('nest create');
  const app = await NestFactory.create(AppModule, {
    rawBody: true,
    cors: {
      ...(!process.env.NOT_SECURED ? { credentials: true } : {}),
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'auth',
        'showorg',
        'impersonate',
        'x-copilotkit-runtime-client-gql-version',
      ],
      exposedHeaders: [
        'reload',
        'onboarding',
        'activate',
        'x-copilotkit-runtime-client-gql-version',
        ...(process.env.NOT_SECURED ? ['auth', 'showorg', 'impersonate'] : []),
      ],
      origin: [
        process.env.FRONTEND_URL,
        // MCP inspector origin — dev only, never in the prod allow-list.
        ...(process.env.NOT_SECURED ? ['http://localhost:6274'] : []),
        ...(process.env.MAIN_URL ? [process.env.MAIN_URL] : []),
      ],
    },
  });
  // pm2 stops the backend with SIGINT (var/docker/start.sh): close the HTTP
  // server and the modules' connections instead of dying mid-request.
  app.enableShutdownHooks();

  try {
    // startMcp boots the AI copilot (Mastra + MCP server). It must never take
    // the whole backend down: if it throws, the copilot should be unavailable,
    // not the entire app. (A Mastra Postgres bug crash-looped bootstrap this way
    // twice — see the mastra_ai_spans column guard in MastraService.)
    await startMcp(app);
  } catch (err) {
    new Logger('startMcp').error(
      'AI copilot / MCP failed to initialise - starting the backend without it.',
      err instanceof Error ? err.stack : String(err)
    );
  }

  app.useGlobalPipes(
    new ValidationPipe(validationPipeOptions)
  );

  // CSP violation reports arrive as application/csp-report or
  // application/reports+json, which the JSON parser skips; read them as text
  // (small) and let the route parse them, so a broken report is not a 400.
  app.use(
    '/public/csp-report',
    text({
      type: ['application/csp-report', 'application/reports+json'],
      limit: '64kb',
    })
  );

  // The AI runtime validates a whole agent/run body with zod, which keeps an
  // issue object per failing array element: 8 MB of `[1,1,...]` cost the
  // process over a GB, 20 MB ran it out of memory. Chat bodies are text and
  // image URLs, so 2 MB is far above a real conversation and far below that.
  // Wrapped, like the parser below: Nest skips its own global JSON parser
  // when it finds a layer named jsonParser on the stack.
  const copilotJson = json({ limit: '2mb' });
  app.use('/copilot/{*splat}', (req: any, res: any, next: any) =>
    copilotJson(req, res, next)
  );

  app.use(
    ['/posts', '/media/{*splat}', '/user/problem-report'],
    (req: any, res: any, next: any) => {
      // Studio routes under /media (refine-design, :id/canvas, :id/design-spec)
      // carry canvas screenshots and JSON that exceed Express's default ~100kb
      // limit. Multipart /upload-simple is
      // untouched — json() skips non-application/json bodies. 25mb bounds a
      // full-canvas PNG data-URL with headroom while keeping the worst case
      // (concurrent large bodies x 3 pm2 workers on a 3.7GiB box) survivable.
      json({ limit: '25mb' })(req, res, next);
    }
  );

  // The backend is a JSON API; the only HTML it serves is Swagger UI (/docs),
  // so the CSP just needs to cover that: self-hosted bundle + the inline
  // styles swagger-ui injects. COEP stays off — it would demand CORP headers
  // on every cross-origin resource (OAuth popups, provider media).
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );
  app.use(cookieParser());
  app.use(sameOriginGuard(ownOrigins()));
  // Event streams (the assistant, MCP) are sent as written: stream.compression.ts.
  app.use(responseCompression());
  app.useGlobalFilters(
    new SubscriptionExceptionFilter(),
    new PermissionDeniedExceptionFilter()
  );
  app.useGlobalFilters(new PostValidationExceptionFilter());
  app.useGlobalFilters(new AiUnavailableExceptionFilter());
  app.useGlobalFilters(new StripeErrorExceptionFilter());
  app.useGlobalFilters(new HttpExceptionFilter());

  // Swagger UI is dev-only (NOT_SECURED is never set in prod): the full
  // endpoint inventory at /docs is free recon for an attacker, and the API
  // needs no public docs.
  if (process.env.NOT_SECURED) {
    loadSwagger(app);
  }

  const port = process.env.PORT || 3000;

  try {
    bootStep('listen');
    await app.listen(port);
    bootStep('listening');
    Logger.log(`Backend started successfully on port ${port}`, 'Bootstrap');

    // Prometheus /metrics on a dedicated internal port (not behind the app's
    // throttle/auth guards). Internal docker-net only; Alloy scrapes it.
    startMetricsServer();

    // Secrets still in a legacy format (plaintext tokens, the fixed-IV
    // cipher) are rewritten into the current one. Fire-and-forget
    // so it never delays or breaks boot; idempotent, so it runs every start.
    runSecretsUpgrade(app).catch((e) =>
      Logger.warn(
        `Secrets upgrade failed: ${e instanceof Error ? e.message : e}`
      )
    );

    checkConfiguration(); // Do this last, so that users will see obvious issues at the end of the startup log without having to scroll up.

    Logger.log(`🚀 Backend is running on: http://localhost:${port}`);
  } catch (e) {
    await failBoot(e);
  }
}

function checkConfiguration() {
  const checker = new ConfigurationChecker();
  checker.readEnvFromProcess();
  checker.check();

  if (checker.hasIssues()) {
    for (const issue of checker.getIssues()) {
      Logger.warn(issue, 'Configuration issue');
    }

    Logger.warn('Configuration issues found: ' + checker.getIssuesCount());
  } else {
    Logger.log('Configuration check completed without any issues');
  }
}

async function runSecretsUpgrade(app: Awaited<ReturnType<typeof NestFactory.create>>) {
  const result = await app.get(SecretsUpgradeService).run();
  // Counts only, never a value.
  Logger.log(`Secrets upgrade: ${JSON.stringify(result)}`, 'SecretsUpgrade');
}

start().catch(failBoot);
