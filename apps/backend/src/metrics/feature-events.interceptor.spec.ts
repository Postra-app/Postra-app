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
  markFeatureActor,
  markFeatureOutcome,
  markFeatureRead,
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

  // The real route has no session: it finds the organisation by the state.
  @Get('/social-connect/:integration/handoff')
  comeBack(@Req() req: { query: { state?: string; error?: string } }) {
    if (req.query.state) {
      markFeatureActor(req, { organizationId: `org-of-${req.query.state}` });
      markFeatureActor(req, { userId: 'user-9' });
    }
    if (req.query.error) {
      markFeatureOutcome(req, 'rejected', req.query.error);
    }
    return { handoff: false };
  }
}

// The assistant's route answers a message and, on every load of the chat
// page, the page's own questions.
@Controller('/copilot')
class FakeCopilotController {
  @Post('/agent')
  agent(@Body() body: { method?: string }, @Req() req: unknown) {
    if (body.method !== 'agent/run') {
      markFeatureRead(req);
    }
    if (body.method === 'broken') {
      throw new BadRequestException('unknown method');
    }
    return { ok: true };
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
        FakeCopilotController,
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

  // Opening the assistant's page was counted as a message to it.
  it('does not count the chat page loading as a message', async () => {
    await call('POST', '/copilot/agent', { method: 'info' });
    expect(events).toEqual([]);
    await call('POST', '/copilot/agent', { method: 'agent/run' });
    expect(events).toEqual([
      expect.objectContaining({ feature: 'assistant.message', outcome: 'ok' }),
    ]);
    // A read that fails is still kept.
    await call('POST', '/copilot/agent', { method: 'broken' });
    expect(events[1]).toMatchObject({
      feature: 'assistant.message',
      outcome: 'rejected',
      code: 'HTTP_400',
    });
  });

  // 13 of 13 connected channels were recorded with no account: the callback
  // route sits outside the session middleware.
  it('records whose attempt it was on a route without a session', async () => {
    await call('GET', '/integrations/social-connect/instagram/handoff?state=s1');
    await call(
      'GET',
      '/integrations/social-connect/instagram/handoff?state=s2&error=access_denied'
    );
    expect(events).toEqual([
      expect.objectContaining({
        feature: 'channels.connect.return',
        outcome: 'ok',
        provider: 'instagram',
        organizationId: 'org-of-s1',
        userId: 'user-9',
      }),
      expect.objectContaining({
        feature: 'channels.connect.return',
        outcome: 'rejected',
        code: 'access_denied',
        organizationId: 'org-of-s2',
      }),
    ]);
  });

  it('says what kind of browser the use came from, never the User-Agent', async () => {
    const instagram =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 410.0.0.26.115';
    await call('GET', '/integrations/social/facebook', undefined, {
      'user-agent': instagram,
    });
    await call('POST', '/posts', { type: 'draft' }, {
      'x-client': 'mobile',
      'user-agent': 'okhttp/4.12.0',
    });
    expect(events.map((e) => e.browser)).toEqual([
      'ios:in-app-instagram',
      'android:app',
    ]);
    expect(JSON.stringify(events)).not.toContain('Mozilla');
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
