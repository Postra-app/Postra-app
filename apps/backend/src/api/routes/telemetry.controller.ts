import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Organization, User } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { GetUserFromRequest } from '@gitroom/nestjs-libraries/user/user.from.request';
import { FeatureEventsDto } from '@gitroom/nestjs-libraries/dtos/telemetry/feature.events.dto';
import { browserKind } from '@gitroom/nestjs-libraries/feature-events/browser.kind';
import { recordFeatureEvent } from '@gitroom/nestjs-libraries/feature-events/feature-events.record';

// Requests per organisation in five minutes. A tab sends one when it is left
// and one now and then while it is used, so a team is far below this. The
// test stack runs a thousand browser sessions on three accounts in that
// time and sets its own number (e2e/stack/stack.env).
export const TELEMETRY_EVENTS_LIMIT =
  Number(process.env.TELEMETRY_EVENTS_LIMIT) || 120;

/**
 * Steps that end in the browser (a Studio export, a file going straight to
 * storage, a screen that fell over) or in the phone app (a purchase in the
 * store, a native sign-in, a request that never reached us) report whether
 * they worked here, so they sit in the same feature events as everything the
 * API records itself.
 */
@ApiTags('Telemetry')
@Controller('/telemetry')
export class TelemetryController {
  @Post('/events')
  @HttpCode(204)
  @Throttle({ default: { ttl: 300_000, limit: TELEMETRY_EVENTS_LIMIT } })
  record(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Body() body: FeatureEventsDto,
    @Headers('x-client') client?: string,
    @Headers('user-agent') userAgent?: string
  ) {
    const mobile = client === 'mobile';
    const browser = browserKind(userAgent, mobile ? 'mobile' : 'web');
    for (const event of body.events) {
      recordFeatureEvent({
        feature: event.feature,
        outcome: event.outcome,
        code: event.code,
        durationMs: event.durationMs,
        client: mobile ? 'mobile' : 'web',
        source: mobile ? 'device' : 'browser',
        browser,
        organizationId: org?.id,
        userId: user?.id,
        ...(event.agoMs ? { createdAt: new Date(Date.now() - event.agoMs) } : {}),
      });
    }
  }
}
