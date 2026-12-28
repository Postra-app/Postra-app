import { expect, request as pwRequest, test } from '@playwright/test';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';

// The MCP server (Settings → Developers) had no test at all. Its handlers are
// raw Express routes outside Nest's ThrottlerGuard, so the per-organisation
// limit (120 requests / 5 min) is all that stops an API key from looping the
// agent's toolset.

const init = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'stack', version: '0' } },
};
const parse = (text: string) => JSON.parse(text.match(/^data: (.*)$/m)?.[1] ?? text);

test('MCP: handshake, tools and the per-organisation limit', async () => {
  test.setTimeout(120_000);
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  const { apiKey } = (await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } }))!;
  const api = await pwRequest.newContext({ baseURL: BACKEND_URL });
  const headers = (key: string, sid?: string) => ({
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${key}`,
    ...(sid ? { 'mcp-session-id': sid } : {}),
  });
  try {
    expect((await api.post('/mcp', { headers: headers('not-a-key'), data: init })).status()).toBe(401);

    const hello = await api.post('/mcp', { headers: headers(apiKey!), data: init });
    expect(hello.status()).toBe(200);
    expect(parse(await hello.text()).result.serverInfo.name).toBe('Postra MCP');
    const sid = hello.headers()['mcp-session-id'];
    await api.post('/mcp', { headers: headers(apiKey!, sid), data: { jsonrpc: '2.0', method: 'notifications/initialized' } });

    const list = await api.post('/mcp', {
      headers: headers(apiKey!, sid),
      data: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    });
    const names = parse(await list.text()).result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(['integrationList', 'integrationSchedulePostTool', 'ask_postra']));

    // 3 requests so far; the 121st in the window is refused.
    const statuses: number[] = [];
    for (let i = 4; i <= 122; i++) {
      const res = await api.post('/mcp', {
        headers: headers(apiKey!, sid),
        data: { jsonrpc: '2.0', id: i, method: 'tools/list' },
      });
      statuses.push(res.status());
    }
    expect(statuses.indexOf(429) + 4).toBe(121);
    expect(statuses.slice(-1)[0]).toBe(429);
  } finally {
    await api.dispose();
    await org.remove();
    await prisma.$disconnect();
  }
});

// Sessions lived in one backend process's memory. With more than one process,
// or after a restart, a connected assistant sent its session id to a process
// that had never seen it and got 404 "Session not found" until it was
// reconnected by hand.
test('MCP keeps answering a client whose session another process started', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  const { apiKey } = (await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } }))!;
  const api = await pwRequest.newContext({ baseURL: BACKEND_URL });
  const headers = (sid?: string) => ({
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${apiKey}`,
    ...(sid ? { 'mcp-session-id': sid } : {}),
  });
  const toolNames = async (sid?: string) => {
    const res = await api.post('/mcp', { headers: headers(sid), data: { jsonrpc: '2.0', id: 7, method: 'tools/list' } });
    expect(res.status(), await res.text()).toBe(200);
    return parse(await res.text()).result.tools.map((t: { name: string }) => t.name);
  };
  try {
    // A session id from a process that is gone (or is the other one).
    expect(await toolNames('3f0c8a52-6d1e-4b7a-9c2d-0e5f1a2b3c4d')).toContain('integrationList');
    // And no session at all, as the next MCP version has none.
    expect(await toolNames()).toContain('ask_postra');
    // Nothing for the client to hold on to.
    const hello = await api.post('/mcp', { headers: headers(), data: init });
    expect(hello.status()).toBe(200);
    expect(hello.headers()['mcp-session-id']).toBeUndefined();
  } finally {
    await api.dispose();
    await org.remove();
    await prisma.$disconnect();
  }
});

// Assistants speak two generations of the protocol: the earlier one opens with
// `initialize`, 2026-07-28 has no handshake. A client of the new one used to
// be refused with 400 "Unsupported protocol version" and start over.
for (const protocolVersion of ['2026-07-28', 'legacy'] as const) {
  test(`a client that speaks only ${protocolVersion} lists the tools and calls one`, async () => {
    const prisma = database();
    const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 1 });
    const { apiKey } = (await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } }))!;
    const { MCPClient } = await import('@mastra/mcp');
    const statuses: number[] = [];
    const client = new MCPClient({
      id: `stack-${protocolVersion}`,
      servers: {
        postra: {
          url: new URL('/mcp', BACKEND_URL),
          protocolVersion,
          requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
          fetch: async (url, init) => {
            const answer = await fetch(url, init);
            // The earlier clients ask for a stream with GET; 405 says there is none.
            if ((init?.method || 'GET') === 'POST') statuses.push(answer.status);
            return answer;
          },
        },
      },
    });
    try {
      const tools = await client.listTools();
      expect(Object.keys(tools)).toEqual(expect.arrayContaining(['postra_integrationList', 'postra_ask_postra']));
      const answer: any = await tools['postra_integrationList'].execute!({}, {} as never);
      expect(JSON.stringify(answer)).toContain('"count":1');
      expect(statuses.filter((status) => status >= 400)).toEqual([]);
    } finally {
      await client.disconnect();
      await org.remove();
      await prisma.$disconnect();
    }
  });
}

// Directories of MCP connectors do not list a server that generates media
// with AI, has a tool that both reads and writes on request, or tells the
// model how to behave in a tool description. /mcp-directory is the same
// server with the tools and descriptions such a directory accepts.
test('the directory connector lists thirteen tools with plain descriptions, and they work', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 1 });
  const { apiKey } = (await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } }))!;
  const api = await pwRequest.newContext({ baseURL: BACKEND_URL });
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${apiKey}`,
  };
  const ask = async (path: string, data: object) => {
    const res = await api.post(path, { headers, data });
    expect(res.status(), await res.text()).toBe(200);
    return parse(await res.text()).result;
  };
  try {
    const hello = await ask('/mcp-directory', init);
    expect(hello.serverInfo.name).toBe('Postra');
    expect(hello.instructions).toContain('integrationList');

    const { tools } = await ask('/mcp-directory', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([
      'deletePost',
      'getAnalytics',
      'integrationList',
      'integrationSchedulePostTool',
      'integrationSchema',
      'listDiscordChannels',
      'listPinterestBoards',
      'listScheduledPosts',
      'listSlackChannels',
      'listWordpressPostTypes',
      'mediaListTool',
      'reschedulePost',
      'uploadFromUrlTool',
    ]);
    for (const tool of tools) {
      expect(tool.annotations?.title, tool.name).toBeTruthy();
      // Each tool says whether it only reads and whether it can destroy.
      expect(typeof tool.annotations.readOnlyHint, tool.name).toBe('boolean');
      expect(typeof tool.annotations.destructiveHint, tool.name).toBe('boolean');
      expect(tool.description, tool.name).not.toMatch(/\b(call it|do not|don't|never|always|you must|tell the user|ask the user|just run|confirmation card)\b/i);
    }
    const hint = (name: string) => tools.find((t: { name: string }) => t.name === name).annotations;
    expect(hint('listScheduledPosts').readOnlyHint).toBe(true);
    expect(hint('deletePost').destructiveHint).toBe(true);
    expect(hint('reschedulePost').destructiveHint).toBe(true);
    expect(hint('integrationSchedulePostTool').destructiveHint).toBe(true);

    // Over MCP there is no Approve card: moving and deleting a post act.
    const draft = await ask('/mcp-directory', {
      jsonrpc: '2.0',
      id: 30,
      method: 'tools/call',
      params: { name: 'listScheduledPosts', arguments: { startDate: null, endDate: null } },
    });
    expect(draft.isError).toBeFalsy();
    const made = await prisma.post.create({
      data: {
        organizationId: org.orgId,
        integrationId: org.channelIds[0],
        group: `dir-${Date.now()}`,
        content: '<p>Directory move and delete</p>',
        publishDate: new Date(Date.now() + 86_400_000),
      },
    });
    const target = new Date(Date.now() + 2 * 86400e3).toISOString();
    const moved = await ask('/mcp-directory', {
      jsonrpc: '2.0', id: 31, method: 'tools/call',
      params: { name: 'reschedulePost', arguments: { id: made.id, date: target } },
    });
    expect(moved.isError, JSON.stringify(moved)).toBeFalsy();
    expect(moved.structuredContent?.status ?? JSON.parse(moved.content[0].text).status).toBe('moved');
    expect((await prisma.post.findUniqueOrThrow({ where: { id: made.id } })).publishDate.toISOString()).toBe(target);
    const gone = await ask('/mcp-directory', {
      jsonrpc: '2.0', id: 32, method: 'tools/call',
      params: { name: 'deletePost', arguments: { group: made.group } },
    });
    expect(gone.isError, JSON.stringify(gone)).toBeFalsy();
    expect(gone.structuredContent?.status ?? JSON.parse(gone.content[0].text).status).toBe('deleted');
    expect((await prisma.post.findUniqueOrThrow({ where: { id: made.id } })).deletedAt).not.toBeNull();

    const called = await ask('/mcp-directory', {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'integrationList', arguments: {} },
    });
    expect(called.isError).toBeFalsy();

    // The full connector is untouched.
    const full = await ask('/mcp', { jsonrpc: '2.0', id: 4, method: 'tools/list' });
    const names = full.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('ask_postra');
    expect(names).toContain('generateImageTool');
    expect(full.tools.find((t: { name: string }) => t.name === 'integrationList').description).not.toBe(
      tools.find((t: { name: string }) => t.name === 'integrationList').description
    );

    // And it is as closed as the full one.
    const anonymous = await api.post('/mcp-directory', { headers: { 'content-type': 'application/json' }, data: init });
    expect(anonymous.status()).toBe(401);
    // An OAuth client is told where to learn how to sign in, and finds the
    // address it connected to there (RFC 9728).
    const pointer = anonymous.headers()['www-authenticate'].match(/resource_metadata="([^"]+)"/)![1];
    const resourcePath = new URL(`${process.env.NEXT_PUBLIC_BACKEND_URL!.replace(/\/+$/, '')}/mcp-directory`).pathname;
    expect(new URL(pointer).pathname).toBe(`/.well-known/oauth-protected-resource${resourcePath}`);
    const metadata = await (await api.get(new URL(pointer).pathname)).json();
    expect(new URL(metadata.resource).pathname).toBe(resourcePath);
    expect(metadata.authorization_servers).toHaveLength(1);
    // The connector people add by hand keeps its own metadata.
    const own = await (await api.get('/.well-known/oauth-protected-resource')).json();
    expect(new URL(own.resource).pathname).toMatch(/\/mcp-oauth$/);
  } finally {
    await api.dispose();
    await org.remove();
    await prisma.$disconnect();
  }
});

// integrationList says it lists the channels posts can go to, but it gave
// disabled ones too, and its output schema drops "disabled", so the assistant
// could not tell them apart and offered a channel nothing publishes to.
test('MCP integrationList leaves out disabled channels', async () => {
  test.setTimeout(60_000);
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 2 });
  const [on, off] = org.channelIds;
  await prisma.integration.update({ where: { id: off }, data: { disabled: true } });
  const { apiKey } = (await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } }))!;
  const api = await pwRequest.newContext({ baseURL: BACKEND_URL });
  const headers = (sid?: string) => ({
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${apiKey}`,
    ...(sid ? { 'mcp-session-id': sid } : {}),
  });
  try {
    const hello = await api.post('/mcp', { headers: headers(), data: init });
    const sid = hello.headers()['mcp-session-id'];
    await api.post('/mcp', { headers: headers(sid), data: { jsonrpc: '2.0', method: 'notifications/initialized' } });
    const res = await api.post('/mcp', {
      headers: headers(sid),
      data: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'integrationList', arguments: {} } },
    });
    expect(res.status(), await res.text()).toBe(200);
    const result = parse(await res.text()).result;
    const ids = (result.structuredContent ?? JSON.parse(result.content[0].text)).output.map(
      (c: { id: string }) => c.id
    );
    expect(ids).toContain(on);
    expect(ids).not.toContain(off);
  } finally {
    await api.dispose();
    await org.remove();
    await prisma.$disconnect();
  }
});

// The server keeps no sessions, so there is no stream for a GET to listen
// on; the transport opened one anyway and held the connection until the load
// balancer cut it. Without a token the answer stays 401 (OAuth discovery).
test('MCP answers GET and DELETE with 405 instead of an open stream', async () => {
  const prisma = database();
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0 });
  const { apiKey } = (await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } }))!;
  const api = await pwRequest.newContext({ baseURL: BACKEND_URL });
  const headers = { accept: 'application/json, text/event-stream', authorization: `Bearer ${apiKey}` };
  try {
    for (const method of ['GET', 'DELETE'] as const) {
      const res = await api.fetch('/mcp', { method, headers, timeout: 10_000 });
      expect(res.status(), method).toBe(405);
      expect(res.headers()['allow']).toBe('POST');
    }
    expect((await api.get('/mcp', { headers: { accept: 'text/event-stream' }, timeout: 10_000 })).status()).toBe(401);
    const oauth = await api.get('/mcp-oauth', { headers: { accept: 'text/event-stream' }, timeout: 10_000 });
    expect(oauth.status()).toBe(401);
    expect(oauth.headers()['www-authenticate']).toBeTruthy();
    expect((await api.post('/mcp', { headers: { ...headers, 'content-type': 'application/json' }, data: init })).status()).toBe(200);
  } finally {
    await api.dispose();
    await org.remove();
    await prisma.$disconnect();
  }
});
