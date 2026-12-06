import { expect, request, test } from '@playwright/test';
import { createHash, randomBytes } from 'crypto';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';

// A customer who comes from ChatGPT can connect it in the first minutes of a
// trial: the connector signs in, lists the channels and saves posts. Only AI
// waits the hour after signup, and the tool says when it unlocks instead of
// failing without a reason.

const CHATGPT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const parse = (text: string) => JSON.parse(text.match(/^data: (.*)$/m)?.[1] ?? text);
const prisma = database();
test.afterAll(() => prisma.$disconnect());

test('a trial a minute old connects ChatGPT, posts work and AI says when it unlocks', async () => {
  const anon = await request.newContext({ baseURL: BACKEND_URL });
  const trial = await throwawayOrg(prisma, {
    tier: 'STANDARD',
    totalChannels: 5,
    channels: 1,
    isTrailing: true,
    createdAt: new Date(),
  });
  try {
    await prisma.user.update({ where: { id: trial.userId }, data: { createdAt: new Date() } });

    const registered = await anon.post('/oauth/register', {
      data: { client_name: 'ChatGPT', redirect_uris: [CHATGPT], token_endpoint_auth_method: 'none' },
    });
    expect(registered.status(), await registered.text()).toBe(201);
    const { client_id } = await registered.json();
    const verifier = randomBytes(32).toString('base64url');
    const approved = await trial.api.post('/oauth/authorize', {
      data: {
        client_id,
        state: 's',
        action: 'approve',
        redirect_uri: CHATGPT,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        organization_id: trial.orgId,
      },
    });
    expect(approved.status(), await approved.text()).toBe(201);
    const code = new URL((await approved.json()).redirect).searchParams.get('code')!;
    const exchanged = await anon.post('/oauth/token', {
      data: { grant_type: 'authorization_code', code, client_id, redirect_uri: CHATGPT, code_verifier: verifier },
    });
    expect(exchanged.status(), await exchanged.text()).toBe(201);
    const token = (await exchanged.json()).access_token as string;

    let id = 0;
    const ask = async (method: string, params: object) => {
      const res = await anon.post('/mcp', {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
        data: { jsonrpc: '2.0', id: ++id, method, params },
      });
      expect(res.status(), await res.text()).toBe(200);
      return parse(await res.text()).result;
    };
    await ask('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'chatgpt', version: '0' } });

    const channels = await ask('tools/call', { name: 'integrationList', arguments: {} });
    expect(channels.isError, JSON.stringify(channels)).toBeFalsy();
    expect(JSON.stringify(channels)).toContain(trial.channelIds[0]);

    const saved = await ask('tools/call', {
      name: 'integrationSchedulePostTool',
      arguments: {
        socialPost: [
          {
            integrationId: trial.channelIds[0],
            isPremium: false,
            date: new Date(Date.now() + 2 * 86_400_000).toISOString(),
            shortLink: false,
            type: 'draft',
            settings: [],
            postsAndComments: [{ content: '<p>First post from ChatGPT</p>', attachments: [] }],
          },
        ],
      },
    });
    expect(saved.isError, JSON.stringify(saved)).toBeFalsy();
    expect(
      await prisma.post.count({ where: { organizationId: trial.orgId, content: { contains: 'First post from ChatGPT' } } })
    ).toBe(1);

    const image = await ask('tools/call', { name: 'generateImageTool', arguments: { prompt: 'A paper boat' } });
    expect(image.isError).toBe(true);
    expect(JSON.stringify(image)).toMatch(/AI tools unlock one hour after signup, in \d+ minutes?\./);
  } finally {
    await anon.dispose();
    await trial.remove();
  }
});
