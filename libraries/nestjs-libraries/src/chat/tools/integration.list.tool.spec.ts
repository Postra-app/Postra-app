import { runChannels } from '@gitroom/nestjs-libraries/chat/agent-instructions';
import { IntegrationListTool } from '@gitroom/nestjs-libraries/chat/tools/integration.list.tool';

const channel = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  name: `Channel ${id}`,
  customName: null,
  picture: null,
  providerIdentifier: 'bluesky',
  profile: id,
  type: 'social',
  disabled: false,
  inBetweenSteps: false,
  ...more,
});

const run = async (integrations: unknown, lost = false) => {
  const tool = new IntegrationListTool({
    getIntegrationsList: async () => [
      channel('c1'),
      channel('c2', { refreshNeeded: lost }),
      channel('c3', { disabled: true }),
    ],
    needsPageSelection: () => false,
  } as never).run();
  const context = new Map<string, unknown>([
    ['organization', JSON.stringify({ id: 'org_1' })],
    ['ui', 'true'],
    // as the controller stores them for the run
    ['integrations', runChannels(integrations)],
  ]);
  return (await tool.execute!({}, { requestContext: context } as never)) as {
    output: { id: string; selected?: boolean; refreshNeeded?: boolean }[];
    count: number;
  };
};

describe('the channel list the assistant reads', () => {
  it('says how many channels there are', async () => {
    const answer = await run([]);
    expect(answer.count).toBe(2);
    expect(answer.output.map((c) => c.id)).toEqual(['c1', 'c2']);
  });

  it('marks the channels the app sent with the run, and still lists the rest', async () => {
    const answer = await run([{ id: 'c2', identifier: 'bluesky' }]);
    expect(answer.output.map((c) => [c.id, c.selected])).toEqual([
      ['c1', false],
      ['c2', true],
    ]);
  });

  it('marks a channel that has to be reconnected, and only that one', async () => {
    const marked = (await run([], true)).output.filter((c) => 'refreshNeeded' in c);
    expect(marked.map((c) => [c.id, c.refreshNeeded])).toEqual([['c2', true]]);
    expect((await run([])).output.some((c) => 'refreshNeeded' in c)).toBe(false);
  });

  it('marks nothing when the app sent none', async () => {
    for (const sent of [[], undefined, 'c1']) {
      expect((await run(sent)).output.every((c) => !('selected' in c))).toBe(true);
    }
  });
});
