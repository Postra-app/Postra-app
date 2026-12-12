import { HttpException } from '@nestjs/common';
import { runWithContext } from '@gitroom/nestjs-libraries/chat/async.storage';
import { setFeatureEventSink } from './feature-events.record';
import { recordToolUses } from './tool.events';

// The assistant and MCP clients schedule posts, make images and read
// analytics through these tools, never through a controller: each call is
// recorded the way a route's use is.
describe('recordToolUses', () => {
  const events: any[] = [];
  beforeAll(() => setFeatureEventSink((e) => void events.push(e)));
  afterAll(() => setFeatureEventSink(undefined));
  beforeEach(() => (events.length = 0));

  const context = (orgId: string) => ({
    requestContext: new Map([['organization', JSON.stringify({ id: orgId })]]),
  });

  it('records a call of the in-app assistant and passes the result on', async () => {
    const tool = recordToolUses('integrationSchedulePostTool', {
      execute: async (input: { a: number }) => ({ doubled: input.a * 2 }),
    });
    await expect(
      (tool.execute as any)({ a: 2 }, context('org-1'))
    ).resolves.toEqual({ doubled: 4 });
    expect(events).toEqual([
      expect.objectContaining({
        feature: 'assistant.tool.integrationscheduleposttool',
        outcome: 'ok',
        client: 'web',
        organizationId: 'org-1',
      }),
    ]);
  });

  it('records an MCP call by its request context', async () => {
    const tool = recordToolUses('ask_postra', {
      execute: async () => 'answer',
    });
    await runWithContext({ requestId: 't', auth: { id: 'org-mcp' } }, () =>
      (tool.execute as any)({}, {})
    );
    expect(events[0]).toMatchObject({
      feature: 'assistant.tool.ask_postra',
      client: 'mcp',
      organizationId: 'org-mcp',
    });
  });

  it('records a failure and still throws it', async () => {
    const tool = recordToolUses('generateImageTool', {
      execute: async () => {
        throw new HttpException('quota', 402);
      },
    });
    await expect((tool.execute as any)({}, context('org-2'))).rejects.toThrow(
      'quota'
    );
    expect(events[0]).toMatchObject({
      outcome: 'rejected',
      code: 'HTTP_402',
    });

    const broken = recordToolUses('getAnalyticsTool', {
      execute: async () => {
        throw new TypeError('x is undefined');
      },
    });
    await expect((broken.execute as any)({}, context('org-2'))).rejects.toThrow();
    expect(events[1]).toMatchObject({
      outcome: 'failed',
      code: 'HTTP_500:TypeError',
    });
  });
});
