import { expect, request, test } from '@playwright/test';
import { createHash, randomBytes } from 'crypto';
import Redis from 'ioredis';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';

// 21 XII 2026, production: a person signed up while connecting Claude, so the
// workspace had no plan. The approval and the token went through, and then
// every MCP call was refused as "invalid_token" (12 times), which Claude reads
// as a broken token. The approval is now refused, with what to do, before a
// token exists.

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const prisma = database();
test.afterAll(() => prisma.$disconnect());

test('a workspace without a plan cannot approve a connector, and is told why', async () => {
  const anon = await request.newContext({ baseURL: BACKEND_URL });
  const owner = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 5, channels: 0 });
  try {
    const registered = await anon.post('/oauth/register', {
      data: { client_name: 'Claude', redirect_uris: [CLAUDE], token_endpoint_auth_method: 'none' },
    });
    expect(registered.status(), await registered.text()).toBe(201);
    const { client_id } = await registered.json();
    const challenge = createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url');
    const approve = () =>
      owner.api.post('/oauth/authorize', {
        data: {
          client_id,
          state: 's',
          action: 'approve',
          redirect_uri: CLAUDE,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          organization_id: owner.orgId,
        },
      });

    await prisma.subscription.deleteMany({ where: { organizationId: owner.orgId } });
    const refused = await approve();
    expect(refused.status(), await refused.text()).toBe(409);
    expect((await refused.json()).message).toBe(
      'This workspace has no plan yet. Choose a plan, then connect again.'
    );

    // Once there is a plan (a trial), the same approval goes through. The
    // plan is written here, not by the Stripe webhook, so the 30-second
    // sign-in cache is cleared the way the webhook clears it.
    await prisma.subscription.create({
      data: { organizationId: owner.orgId, subscriptionTier: 'STANDARD', period: 'MONTHLY', totalChannels: 5, isLifetime: false },
    });
    const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:56379');
    await redis.del(`authctx:${owner.userId}`);
    redis.disconnect();
    const approved = await approve();
    expect(approved.status(), await approved.text()).toBe(201);
    expect(new URL((await approved.json()).redirect).searchParams.get('code')).toBeTruthy();
  } finally {
    await owner.remove();
    await anon.dispose();
  }
});
