import { expect, request, test } from '@playwright/test';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';

// An organisation without a subscription used to read its channels, posts,
// analytics and media through MCP, which checked only the key. No tool runs
// for it. But its key is good, and a 401 tells an assistant the opposite: it
// sends the person to sign in again and never says that the plan has ended.
// So the connection stays and every call answers why.

const call = (method: string, id: number, params = {}) => ({ jsonrpc: '2.0', id, method, params });
const init = call('initialize', 1, {
  protocolVersion: '2025-03-26',
  capabilities: {},
  clientInfo: { name: 'stack', version: '0' },
});
const NO_PLAN = /^This Postra workspace has no active plan\./;

for (const path of ['/mcp', '/mcp-oauth', '/mcp-directory']) {
  test(`no subscription: ${path} stays connected and every tool says why it does not run`, async () => {
    const prisma = database();
    const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 1 });
    const { apiKey } = await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } });
    const api = await request.newContext({
      baseURL: BACKEND_URL,
      extraHTTPHeaders: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${apiKey}`,
      },
    });
    const send = async (data: unknown) => {
      const res = await api.post(path, { data: data as object });
      return { status: res.status(), text: await res.text() };
    };
    try {
      // With the plan the channel is listed, so the refusals below hide something.
      const before = await send(call('tools/call', 2, { name: 'integrationList', arguments: {} }));
      expect(before.status, before.text).toBe(200);
      expect(before.text).not.toMatch(/no active plan/);

      await prisma.subscription.deleteMany({ where: { organizationId: org.orgId } });

      expect((await send(init)).status, 'the handshake').toBe(200);
      const list = await send(call('tools/list', 3));
      expect(list.status, 'the list of tools').toBe(200);
      expect(list.text).toContain('integrationList');

      const refused = await send(call('tools/call', 4, { name: 'integrationList', arguments: {} }));
      expect(refused.status, refused.text).toBe(200);
      const answer = JSON.parse(refused.text);
      expect(answer.id).toBe(4);
      expect(answer.result.isError).toBe(true);
      expect(answer.result.content).toEqual([{ type: 'text', text: expect.stringMatching(NO_PLAN) }]);

      // A call cannot hide behind the handshake in one request.
      const batch = await send([init, call('tools/call', 5, { name: 'mediaListTool', arguments: {} })]);
      expect(batch.text).toMatch(/no active plan/);
      expect(batch.text).not.toContain('serverInfo');
      expect(JSON.parse(batch.text).map((m: { id: number }) => m.id), 'both requests are answered').toEqual([1, 5]);

      // The refusal is seen in the daily check, under the tool that was asked for.
      await expect
        .poll(() =>
          prisma.featureEvent.count({
            where: { organizationId: org.orgId, feature: 'assistant.tool.integrationlist', outcome: 'rejected', code: 'NO_PLAN' },
          })
        )
        .toBe(1);
    } finally {
      await api.dispose();
      await org.remove();
      await prisma.$disconnect();
    }
  });
}

test('no subscription: the public API still refuses the key', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  const { apiKey } = await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } });
  await prisma.subscription.deleteMany({ where: { organizationId: org.orgId } });
  const api = await request.newContext({ baseURL: BACKEND_URL });
  try {
    const rest = await api.get('/public/v1/is-connected', { headers: { authorization: apiKey! } });
    expect(rest.status()).toBe(401);
  } finally {
    await api.dispose();
    await org.remove();
    await prisma.$disconnect();
  }
});
