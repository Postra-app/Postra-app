import { APIRequestContext, expect, request, test } from '@playwright/test';
import { createHash, randomBytes } from 'crypto';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';

// One connector (one registered client) used by the same person for the same
// organisation from two places, e.g. ChatGPT and Codex, or a directory's
// daily scan and a person testing it. The grant held a single token, so each
// new sign-in replaced it and the other place got 401 "Invalid API Key or
// OAuth token" from then on. Each sign-in now gets a token of its own; up to
// ten per grant, as GitHub keeps for OAuth apps.

const CHATGPT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const prisma = database();
test.afterAll(() => prisma.$disconnect());

const mcpStatus = (api: APIRequestContext, token: string) =>
  api
    .post('/mcp', {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      data: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
    })
    .then((res) => res.status());

const signIn = async (anon: APIRequestContext, owner: { api: APIRequestContext; orgId: string }, clientId: string) => {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const approved = await owner.api.post('/oauth/authorize', {
    data: {
      client_id: clientId,
      state: 's',
      action: 'approve',
      redirect_uri: CHATGPT,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      organization_id: owner.orgId,
    },
  });
  expect(approved.status(), await approved.text()).toBe(201);
  const code = new URL((await approved.json()).redirect).searchParams.get('code')!;
  const token = await anon.post('/oauth/token', {
    data: { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: CHATGPT, code_verifier: verifier },
  });
  expect(token.status(), await token.text()).toBe(201);
  return (await token.json()).access_token as string;
};

test('a second sign-in with the same connector and account keeps the first one working', async () => {
  const anon = await request.newContext({ baseURL: BACKEND_URL });
  const owner = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 1 });
  try {
    const registered = await anon.post('/oauth/register', {
      data: { client_name: 'ChatGPT', redirect_uris: [CHATGPT], token_endpoint_auth_method: 'none' },
    });
    expect(registered.status(), await registered.text()).toBe(201);
    const { client_id } = await registered.json();

    const first = await signIn(anon, owner, client_id);
    const second = await signIn(anon, owner, client_id);
    expect(second).not.toBe(first);
    expect(await mcpStatus(anon, first)).toBe(200);
    expect(await mcpStatus(anon, second)).toBe(200);

    // Approved Apps shows the app once, however many sign-ins it has.
    const listed = await (await owner.api.get('/user/approved-apps')).json();
    expect(listed.filter((a: { oauthApp: { name: string } }) => a.oauthApp.name === 'ChatGPT')).toHaveLength(1);

    // Ten tokens per grant: the eleventh sign-in ends the oldest one.
    const more: string[] = [];
    for (let i = 0; i < 9; i++) more.push(await signIn(anon, owner, client_id));
    expect(await mcpStatus(anon, first)).toBe(401);
    expect(await mcpStatus(anon, second)).toBe(200);
    expect(await mcpStatus(anon, more[8])).toBe(200);

    // Revoking the app ends every token it has.
    const revoked = await owner.api.delete(`/user/approved-apps/${listed[0].id}`);
    expect(revoked.status(), await revoked.text()).toBe(200);
    expect(await mcpStatus(anon, second)).toBe(401);
    expect(await mcpStatus(anon, more[8])).toBe(401);

    // Approving it again later gives a new token and leaves the old ones dead.
    const again = await signIn(anon, owner, client_id);
    expect(await mcpStatus(anon, again)).toBe(200);
    expect(await mcpStatus(anon, second)).toBe(401);
    expect(await mcpStatus(anon, more[8])).toBe(401);
  } finally {
    await anon.dispose();
    await owner.remove();
  }
});

// Tokens live in OAuthAccessToken only. The old single-token column of
// OAuthAuthorization was emptied on 18 XII 2026 and dropped on 19 XII; a
// sign-in, a revoke and a new approval must work without it.
test('the old token column is gone and sign-in works without it', async () => {
  const columns = await prisma.$queryRaw<{ column_name: string }[]>`
    SELECT column_name FROM information_schema.columns
    WHERE table_name = 'OAuthAuthorization' AND column_name = 'accessToken'`;
  expect(columns).toEqual([]);

  const anon = await request.newContext({ baseURL: BACKEND_URL });
  const owner = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 1 });
  try {
    const { client_id } = await (
      await anon.post('/oauth/register', {
        data: { client_name: 'ChatGPT', redirect_uris: [CHATGPT], token_endpoint_auth_method: 'none' },
      })
    ).json();
    const first = await signIn(anon, owner, client_id);
    const second = await signIn(anon, owner, client_id);
    expect(await mcpStatus(anon, first)).toBe(200);
    expect(await mcpStatus(anon, second)).toBe(200);

    // A revoked grant approved again: only the new token works.
    const grant = await prisma.oAuthAuthorization.findFirstOrThrow({
      where: { organizationId: owner.orgId, oauthApp: { clientId: client_id } },
    });
    await prisma.oAuthAuthorization.update({ where: { id: grant.id }, data: { revokedAt: new Date() } });
    const third = await signIn(anon, owner, client_id);
    expect(await mcpStatus(anon, third)).toBe(200);
    expect(await mcpStatus(anon, first)).toBe(401);
    expect(await mcpStatus(anon, second)).toBe(401);
  } finally {
    await anon.dispose();
    await owner.remove();
  }
});

// A revoke and a new approval of the same grant at the same moment. The
// approval read the grant as active while the revoke was still running, then
// wrote revokedAt back to null: every revoked token worked again.
test('an approval racing a revoke does not bring the revoked tokens back', async () => {
  const anon = await request.newContext({ baseURL: BACKEND_URL });
  const owner = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 5, channels: 1 });
  try {
    const { client_id } = await (
      await anon.post('/oauth/register', {
        data: { client_name: 'ChatGPT', redirect_uris: [CHATGPT], token_endpoint_auth_method: 'none' },
      })
    ).json();
    const revokedToken = await signIn(anon, owner, client_id);
    const grant = await prisma.oAuthAuthorization.findFirstOrThrow({
      where: { organizationId: owner.orgId, oauthApp: { clientId: client_id } },
    });

    let approval: Promise<string> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.oAuthAuthorization.update({ where: { id: grant.id }, data: { revokedAt: new Date() } });
        // The approval starts while the revoke is not yet committed.
        approval = signIn(anon, owner, client_id);
        await new Promise((resolve) => setTimeout(resolve, 1_500));
      },
      { timeout: 10_000 }
    );
    const fresh = await approval!;

    expect(await mcpStatus(anon, revokedToken)).toBe(401);
    expect(await mcpStatus(anon, fresh)).toBe(200);
  } finally {
    await anon.dispose();
    await owner.remove();
  }
});
