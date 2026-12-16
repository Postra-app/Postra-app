import { expect, test } from '@playwright/test';
import { database, throwawayOrg, makeAdministrator } from '../helpers';

// What AI costs per customer: the margin guard's report (the last 30 days
// against what the customer really pays) and the month as the admin's "Cost &
// margin" shows it. Admins only. The stack has no Stripe key, so nobody here
// has paid: payments are covered by stripe.plan-payments.spec.ts.

const prisma = database();
test.afterAll(() => prisma.$disconnect());

test('AI of an organisation that pays nothing shows in the report and in its month, for admins only', async () => {
  const admin = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 3, channels: 0 });
  const heavy = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 3, channels: 1, provider: 'x' });
  const month = new Date().toISOString().slice(0, 7);
  try {
    for (const path of ['/admin/ai-costs', '/admin/customer-months']) {
      expect((await heavy.api.get(path)).status(), path).toBe(403);
    }

    const adminUser = await prisma.userOrganization.findFirstOrThrow({ where: { organizationId: admin.orgId } });
    await makeAdministrator(prisma, { api: admin.api, userId: adminUser.userId });
    // 40 clips at $0.175 = $7: 18% of Pro's price, which nobody paid.
    await prisma.aiUsage.createMany({
      data: [
        { organizationId: heavy.orgId, engine: 'video', model: 'veo3_lite', unit: 'videos', inputAmount: 40 },
        { organizationId: heavy.orgId, engine: 'image', model: 'gpt-image', unit: 'images', inputAmount: 2 },
      ],
    });
    const channel = await prisma.integration.findFirstOrThrow({ where: { organizationId: heavy.orgId } });
    const post = { organizationId: heavy.orgId, integrationId: channel.id, state: 'PUBLISHED' as const, publishDate: new Date(), releaseId: '1', group: `cost-${heavy.orgId}` };
    const first = await prisma.post.create({ data: { ...post, content: '<p>Read https://example.com</p>' } });
    await prisma.post.create({ data: { ...post, content: '<p>More at https://example.com</p>', parentPostId: first.id } });

    await expect.poll(async () => (await admin.api.get('/admin/ai-costs')).status(), { timeout: 60_000 }).toBe(200);
    const guard = await (await admin.api.get('/admin/ai-costs')).json();
    const row = guard.organizations.find((r: any) => r.organizationId === heavy.orgId);
    expect(row).toMatchObject({ tier: 'PRO', kind: 'FREE', paysGbp: 0, share: null, alert: true });
    expect(row.costUsd).toBeCloseTo(7.106, 3);

    const refreshed = await admin.api.post('/admin/customer-months/refresh');
    expect(refreshed.status(), await refreshed.text()).toBe(201);
    const report = await (await admin.api.get(`/admin/customer-months?month=${month}`)).json();
    const recorded = report.rows.find((r: any) => r.organizationId === heavy.orgId);
    expect(recorded).toMatchObject({ kind: 'FREE', plan: 'PRO', incomePence: 0, paysPence: 0, xPosts: 2 });
    expect(recorded.aiVideosUsd).toBeCloseTo(7, 6);
    expect(recorded.aiImagesUsd).toBeCloseTo(0.106, 6);
    // The first post with its link, and the reply at the price of a plain one.
    expect(recorded.xUsd).toBeCloseTo(0.215, 6);
    expect(recorded.leftPence).toBe(-Math.round(((7.106 + 0.215) / report.usdPerGbp) * 100));
    expect(report.rows.find((r: any) => r.organizationId === admin.orgId).kind).toBe('INTERNAL');

    expect((await admin.api.get('/admin/customer-months?month=2026-13')).status()).toBe(400);

    // Its organisation deleted, the month keeps the amounts without the name.
    await prisma.organization.delete({ where: { id: heavy.orgId } });
    expect(await prisma.customerMonth.findUniqueOrThrow({ where: { id: recorded.id } })).toMatchObject({
      organizationId: null,
      aiVideosUsd: 7,
    });
    await prisma.customerMonth.delete({ where: { id: recorded.id } });
  } finally {
    await prisma.aiUsage.deleteMany({ where: { organizationId: heavy.orgId } });
    await heavy.remove();
    await prisma.customerMonth.deleteMany({ where: { organizationId: admin.orgId } });
    await admin.remove();
  }
});
