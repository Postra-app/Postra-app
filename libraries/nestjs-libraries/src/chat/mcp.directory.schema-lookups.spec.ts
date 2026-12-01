// A module, so its require() bindings do not collide with other specs.
export {};
jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { directoryTools, DIRECTORY_LOOKUPS, DIRECTORY_INSTRUCTIONS, DIRECTORY_TOOLS } = require('./mcp.directory');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { IntegrationManager, socialIntegrationList } = require('../integrations/integration.manager');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { IntegrationValidationTool } = require('./tools/integration.validation.tool');

// A directory of MCP connectors reviews every operation a model can call. The
// directory's integrationSchema answered with the channel methods of the full
// connector (run there through triggerTool, which a directory has not got),
// so it advertised operations nobody could call: subreddits, flairs, Medium
// publications and more. Every operation it names must be a tool the
// directory lists.

// The real channel methods, as the full connector's integrationSchema
// answers them.
const channelMethods: Record<string, { methodName: string }[]> =
  IntegrationManager.prototype.getAllTools.call({});

class FakeTool {
  constructor(public id: string, public description: string, private answer?: (input: any) => unknown) {}
  execute(input: any) {
    return this.answer ? this.answer(input) : this.id;
  }
}

const shared: Record<string, FakeTool> = {
  ...Object.fromEntries(
    Object.keys(DIRECTORY_TOOLS).map((id) => [id, new FakeTool(id, 'full')])
  ),
  integrationSchema: new FakeTool('integrationSchema', 'full', (input) => ({
    output: {
      rules: '',
      maxLength: 1,
      settings: {},
      tools: channelMethods[input.platform] ?? [],
    },
  })),
  triggerTool: new FakeTool('triggerTool', 'full'),
};
const own = Object.fromEntries(
  Object.keys(DIRECTORY_LOOKUPS).map((id) => [id, new FakeTool(id, id)])
);
const listed = directoryTools(shared, own);

describe('integrationSchema in a directory', () => {
  it('the full connector does have channel methods without a tool of their own', () => {
    const all = Object.values(channelMethods).flat().map((t) => t.methodName);
    expect(all.length).toBeGreaterThan(Object.keys(DIRECTORY_LOOKUPS).length);
  });

  it.each(socialIntegrationList.map((p: any) => p.identifier))(
    '%s: every lookup it names is a listed tool',
    async (platform: string) => {
      const { output } = await listed.integrationSchema.execute({ platform }, {});
      for (const tool of output.tools) {
        expect(Object.keys(listed)).toContain(tool.methodName);
      }
    }
  );

  it('names each platform lookup by its tool name', async () => {
    const { output } = await listed.integrationSchema.execute({ platform: 'pinterest' }, {});
    expect(output.tools.map((t: any) => t.methodName)).toEqual(['listPinterestBoards']);
  });

  it('Reddit and Medium name nothing (no subreddits, no publications)', async () => {
    for (const platform of ['reddit', 'medium']) {
      const { output } = await listed.integrationSchema.execute({ platform }, {});
      expect(output.tools).toEqual([]);
    }
  });

  it('the full connector still answers with every channel method', async () => {
    const { output } = await shared.integrationSchema.execute({ platform: 'reddit' });
    expect(output.tools.length).toBeGreaterThan(0);
  });

  it('the server instructions name only listed tools', () => {
    const named = DIRECTORY_INSTRUCTIONS.match(/\b[a-z]+[A-Z][A-Za-z]+\b/g) ?? [];
    for (const name of named) {
      expect(Object.keys(listed)).toContain(name);
    }
  });

  it("the answer's schema does not send the model to triggerTool", () => {
    const tool = new IntegrationValidationTool({} as any).run();
    const shape = JSON.stringify(tool.outputSchema?.toJSONSchema?.() ?? tool.outputSchema);
    expect(shape).not.toContain('triggerTool');
  });
});
