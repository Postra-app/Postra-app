import {
  BadRequestException,
  Body,
  CanActivate,
  ForbiddenException,
  UseGuards,
  Controller,
  Delete,
  Get,
  HttpException,
  INestApplication,
  Post,
  Req,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  FeatureEventsGuard,
  FeatureEventsInterceptor,
  markFeatureOutcome,
} from './feature-events.interceptor';

// A plan limit or a trial's daily AI allowance refuses in a guard, before
// any interceptor runs.
class PlanLimitGuard implements CanActivate {
  canActivate(): boolean {
    throw new ForbiddenException('Upgrade your plan');
  }
}
import {
  featureEventsCounter,
  setFeatureEventSink,
} from '@gitroom/nestjs-libraries/feature-events/feature-events.record';

class SlowAiException extends HttpException {
  constructor() {
    super('AI is not answering', 503);
  }
}

// Same paths as the real controllers, so the catalog names them.
@Controller('/posts')
class FakePostsController {
  @Get()
  list(): string[] {
    return [];
  }

  @Post()
  create(@Body() body: { type: string }) {
    return { created: body.type };
  }

  @Post('/tags')
  tag() {
    throw new BadRequestException('name is required');
  }

  @Get('/tags')
  tags() {
    throw new Error('database went away');
  }

  @Post('/generator')
  generate() {
    throw new SlowAiException();
  }

  @Post('/generator/draft')
  @UseGuards(PlanLimitGuard)
  draft() {
    return { ok: true };
  }

  @Post('/separate-posts')
  separate(@Req() req: unknown) {
    markFeatureOutcome(req, 'failed', 'AI_EMPTY');
    return { posts: [] as string[] };
  }
}

@Controller('/integrations')
class FakeIntegrationsController {
  @Get('/social/:integration')
  start() {
    return { url: 'https://platform.test/authorize' };
  }

  @Post('/social-connect/:integration')
  finish() {
    throw new ForbiddenException('The platform refused');
  }
}

@Controller('/admin')
class FakeAdminController {
  @Delete('/delete-user')
  remove() {
    return { ok: true };
  }
}

describe('FeatureEventsInterceptor', () => {
  let app: INestApplication;
  let base: string;
  const events: any[] = [];

  beforeAll(async () => {
    setFeatureEventSink((event) => {
      events.push(event);
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [
        FakePostsController,
        FakeIntegrationsController,
        FakeAdminController,
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalGuards(new FeatureEventsGuard());
    app.useGlobalInterceptors(new FeatureEventsInterceptor());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    setFeatureEventSink(undefined);
    await app.close();
  });

  beforeEach(() => {
    events.length = 0;
  });

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {}
  ) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    await res.text();
    // `finish` fires as the response ends; give the listener its turn.
    await new Promise((r) => setImmediate(r));
    return res.status;
  };

  it('records a use a guard refused, which no interceptor sees', async () => {
    expect(await call('POST', '/posts/generator/draft', {})).toBe(403);
    expect(events).toEqual([
      expect.objectContaining({
        feature: 'composer.ai.generate_draft',
        outcome: 'rejected',
        code: 'HTTP_403',
      }),
    ]);
  });

  it('records a use once, with the guard and the interceptor both on', async () => {
    expect(await call('POST', '/posts', { type: 'draft' })).toBe(201);
    expect(events).toHaveLength(1);
  });

  it('records a use that worked, named by the composer action', async () => {
    expect(await call('POST', '/posts', { type: 'schedule' })).toBe(201);
    expect(events).toEqual([
      expect.objectContaining({
        feature: 'composer.post.schedule',
        outcome: 'ok',
        client: 'web',
      }),
    ]);
    expect(events[0].code).toBeUndefined();
    expect(events[0].durationMs).toBeGreaterThanOrEqual(0);
  });

  it('tells the phone app apart', async () => {
    await call('POST', '/posts', { type: 'draft' }, { 'x-client': 'mobile' });
    expect(events[0]).toMatchObject({
      feature: 'composer.post.draft',
      client: 'mobile',
    });
  });

  it('says which platform a channel was being connected to', async () => {
    expect(await call('GET', '/integrations/social/linkedin-page')).toBe(200);
    expect(await call('POST', '/integrations/social-connect/tiktok', {})).toBe(
      403
    );
    expect(events).toEqual([
      expect.objectContaining({
        feature: 'channels.connect.start',
        outcome: 'ok',
        provider: 'linkedin-page',
      }),
      expect.objectContaining({
        feature: 'channels.connect',
        outcome: 'rejected',
        code: 'HTTP_403',
        provider: 'tiktok',
      }),
    ]);
  });

  it('keeps anything that is not a provider name out of the platform', async () => {
    await call('GET', '/integrations/social/Not%20A%20Provider%3Cscript%3E');
    expect(events[0].feature).toBe('channels.connect.start');
    expect(events[0].provider).toBeUndefined();
    await call('POST', '/posts', { type: 'draft' });
    expect(events[1].provider).toBeUndefined();
  });

  it('records a refused request as rejected with its status', async () => {
    expect(await call('POST', '/posts/tags', {})).toBe(400);
    expect(events[0]).toMatchObject({
      feature: 'composer.tag.create',
      outcome: 'rejected',
      code: 'HTTP_400',
    });
  });

  it('records a failure with the exception that caused it', async () => {
    expect(await call('POST', '/posts/generator', {})).toBe(503);
    expect(events[0]).toMatchObject({
      feature: 'composer.ai.generate',
      outcome: 'failed',
      code: 'HTTP_503:SlowAiException',
    });
  });

  it('records a read only when it fails', async () => {
    expect(await call('GET', '/posts')).toBe(200);
    expect(events).toEqual([]);
    expect(await call('GET', '/posts/tags')).toBe(500);
    expect(events[0]).toMatchObject({
      feature: 'composer.tags.load',
      outcome: 'failed',
      code: 'HTTP_500',
    });
  });

  it('follows the handler when it answered 200 but did not work', async () => {
    expect(await call('POST', '/posts/separate-posts', {})).toBe(201);
    expect(events[0]).toMatchObject({
      feature: 'composer.ai.thread_split',
      outcome: 'failed',
      code: 'AI_EMPTY',
    });
  });

  it('leaves our own admin panel out', async () => {
    expect(await call('DELETE', '/admin/delete-user')).toBe(200);
    expect(events).toEqual([]);
  });

  it('counts uses for Grafana without the organisation', async () => {
    const before =
      (await featureEventsCounter.get()).values.find(
        (v) =>
          v.labels.feature === 'composer.post.now' && v.labels.outcome === 'ok'
      )?.value ?? 0;
    await call('POST', '/posts', { type: 'now' });
    const after = (await featureEventsCounter.get()).values.find(
      (v) =>
        v.labels.feature === 'composer.post.now' && v.labels.outcome === 'ok'
    );
    expect(after?.value).toBe(before + 1);
    expect(Object.keys(after?.labels ?? {}).sort()).toEqual([
      'feature',
      'outcome',
      'source',
    ]);
  });

  it('does not break the request when recording throws', async () => {
    setFeatureEventSink(() => {
      throw new Error('database down');
    });
    try {
      expect(await call('POST', '/posts', { type: 'now' })).toBe(201);
    } finally {
      setFeatureEventSink((event) => {
        events.push(event);
      });
    }
  });
});
