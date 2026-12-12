import { ValidationPipe } from '@nestjs/common';
import { validationPipeOptions } from '@gitroom/backend/validation.pipe.options';
import { FeatureEventsDto } from '@gitroom/nestjs-libraries/dtos/telemetry/feature.events.dto';
import { setFeatureEventSink } from '@gitroom/nestjs-libraries/feature-events/feature-events.record';
import { TelemetryController } from './telemetry.controller';

// The browser reports the steps that end in it (a Studio export, an upload
// straight to storage, a screen that fell over). It may only use names the
// catalog lists and codes, never free text: what it sends ends up as labels
// in Grafana and rows anyone with the admin panel reads.
describe('POST /telemetry/events', () => {
  const pipe = new ValidationPipe(validationPipeOptions);
  const validate = (body: unknown) =>
    pipe.transform(body, { type: 'body', metatype: FeatureEventsDto });

  const events: any[] = [];
  beforeAll(() => setFeatureEventSink((e) => void events.push(e)));
  afterAll(() => setFeatureEventSink(undefined));

  it('records each event from the browser with the account', async () => {
    const body = await validate({
      events: [
        { feature: 'studio.export.image', outcome: 'ok', durationMs: 1830 },
        { feature: 'media.upload.browser', outcome: 'failed', code: 'NetworkError' },
      ],
    });
    new TelemetryController().record(
      { id: 'org-1' } as any,
      { id: 'user-1' } as any,
      body
    );
    expect(events).toEqual([
      expect.objectContaining({
        feature: 'studio.export.image',
        outcome: 'ok',
        source: 'browser',
        client: 'web',
        organizationId: 'org-1',
        userId: 'user-1',
      }),
      expect.objectContaining({
        feature: 'media.upload.browser',
        outcome: 'failed',
        code: 'NetworkError',
      }),
    ]);
  });

  it('records what the phone app reports as coming from the device', async () => {
    events.length = 0;
    const body = await validate({
      events: [
        { feature: 'mobile.purchase', outcome: 'rejected', code: 'cancelled' },
        {
          feature: 'client.request.unanswered',
          outcome: 'failed',
          code: 'timeout:POST:_posts',
        },
      ],
    });
    new TelemetryController().record(
      { id: 'org-1' } as any,
      { id: 'user-1' } as any,
      body,
      'mobile'
    );
    expect(events).toEqual([
      expect.objectContaining({
        feature: 'mobile.purchase',
        outcome: 'rejected',
        code: 'cancelled',
        client: 'mobile',
        source: 'device',
        organizationId: 'org-1',
      }),
      expect.objectContaining({
        feature: 'client.request.unanswered',
        client: 'mobile',
        source: 'device',
      }),
    ]);
  });

  it('refuses a name the catalog does not list', async () => {
    await expect(
      validate({ events: [{ feature: 'made.up', outcome: 'ok' }] })
    ).rejects.toThrow();
  });

  it('refuses a message in place of a code', async () => {
    await expect(
      validate({
        events: [
          {
            feature: 'page.crash',
            outcome: 'failed',
            code: 'Cannot read properties of undefined (reading jane@example.com)',
          },
        ],
      })
    ).rejects.toThrow();
  });

  it('refuses a batch larger than twenty', async () => {
    await expect(
      validate({
        events: Array.from({ length: 21 }, () => ({
          feature: 'studio.download',
          outcome: 'ok',
        })),
      })
    ).rejects.toThrow();
  });
});
