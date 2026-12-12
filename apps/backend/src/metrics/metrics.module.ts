import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { HttpMetricsInterceptor } from './http-metrics.interceptor';
import { FeatureEventsInterceptor } from './feature-events.interceptor';

// Registers the global RED interceptor and the one that records each
// customer use of a feature (feature-events.interceptor.ts). The /metrics
// endpoint itself is served by a standalone server on a dedicated internal
// port (startMetricsServer in main.ts) to bypass the app's global
// throttle/auth guards — see ./metrics.ts.
@Module({
  providers: [
    {
      provide: APP_INTERCEPTOR,
      useClass: HttpMetricsInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: FeatureEventsInterceptor,
    },
  ],
})
export class MetricsModule {}
