import { APIRequestContext, expect, request, test } from '@playwright/test';
import { BACKEND_URL, database, throwawayOrg } from '../helpers';

// "How many AI images and videos can I still make this month?" The assistant
// answered that it could not see the limit and pointed at the settings. It
// now has a tool that reads the numbers Billing shows: what the plan
// includes, what is used, what is left and the day they start again.

const prisma = database();
test.afterAll(() => prisma.$disconnect());

const init = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'stack', version: '0' } },
};
const parse = (text: string) => JSON.parse(text.match(/^data: (.*)$/m)?.[1] ?? text);

const allowanceOf = async (api: APIRequestContext, apiKey: string) => {
  const headers = (sid?: string) => ({
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${apiKey}`,
    ...(sid ? { 'mcp-session-id': sid } : {}),
  });
  const hello = await api.post('/mcp', { headers: headers(), data: init });
  const sid = hello.headers()['mcp-session-id'];
  await api.post('/mcp', { headers: headers(sid), data: { jsonrpc: '2.0', method: 'notifications/initialized' } });
  const list = await api.post('/mcp', { headers: headers(sid), data: { jsonrpc: '2.0', id: 2, method: 'tools/list' } });
  const tool = parse(await list.text()).result.tools.find((t: { name: string }) => t.name === 'aiAllowanceTool');
  expect(tool, 'the tool is offered').toBeTruthy();
  // It only reads.
  expect(tool.annotations.readOnlyHint).toBe(true);
  expect(tool.annotations.destructiveHint).toBe(false);
  const call = await api.post('/mcp', {
    headers: headers(sid),
    data: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'aiAllowanceTool', arguments: {} } },
  });
  expect(call.status(), await call.text()).toBe(200);
  const result = parse(await call.text()).result;
  expect(result.isError, JSON.stringify(result)).toBeFalsy();
  return result.structuredContent ?? JSON.parse(result.content[0].text);
};

test('on a plan: what is included, used and left of AI images and clips, and the day it starts again', async () => {
  const org = await throwawayOrg(prisma, { tier: 'STANDARD', totalChannels: 5, channels: 0 });
  const { apiKey } = await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } });
  const api = await request.newContext({ baseURL: BACKEND_URL });
  try {
    const before = await allowanceOf(api, apiKey!);
    expect(before.plan).toBe('Starter');
    expect(before.trial).toBe(false);
    expect(before.images.included).toBeGreaterThan(0);
    expect(before.images).toEqual({ included: before.images.included, used: 0, left: before.images.included });
    expect(before.writing).toBe('not limited');
    // The fair-use number behind the assistant is not shown.
    expect(before.assistantQuestions).toBe('not limited');
    expect(JSON.stringify(before)).not.toContain('2200');
    // Within the next month, a date and nothing else.
    expect(before.startsAgainOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const days = (new Date(before.startsAgainOn).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(-1);
    expect(days).toBeLessThan(32);

    // Three images and one clip made in this period; one image in the last.
    const now = new Date();
    await prisma.credits.createMany({
      data: [
        { organizationId: org.orgId, credits: 1, type: 'ai_images', createdAt: now },
        { organizationId: org.orgId, credits: 1, type: 'ai_images', createdAt: now },
        { organizationId: org.orgId, credits: 1, type: 'ai_images', createdAt: now },
        { organizationId: org.orgId, credits: 1, type: 'ai_videos', createdAt: now },
        { organizationId: org.orgId, credits: 1, type: 'ai_images', createdAt: new Date(Date.now() - 45 * 86_400_000) },
      ],
    });
    const after = await allowanceOf(api, apiKey!);
    expect(after.images).toEqual({ included: before.images.included, used: 3, left: before.images.included - 3 });
    expect(after.videoClips).toEqual({
      included: before.videoClips.included,
      used: 1,
      left: before.videoClips.included - 1,
    });
    // Nothing that sells another plan.
    expect(JSON.stringify(after)).not.toMatch(/upgrade|higher plan/i);
  } finally {
    await api.dispose();
    await prisma.credits.deleteMany({ where: { organizationId: org.orgId } });
    await org.remove();
  }
});

test("on a free trial: the trial's own numbers, questions to the assistant included", async () => {
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 6, channels: 0, isTrailing: true });
  const { apiKey } = await prisma.organization.findUniqueOrThrow({ where: { id: org.orgId } });
  const api = await request.newContext({ baseURL: BACKEND_URL });
  try {
    await prisma.credits.create({ data: { organizationId: org.orgId, credits: 1, type: 'ai_videos' } });
    const trial = await allowanceOf(api, apiKey!);
    expect(trial).toMatchObject({
      plan: 'Pro',
      trial: true,
      images: { included: 10, used: 0, left: 10 },
      videoClips: { included: 1, used: 1, left: 0 },
      startsAgainOn: null,
    });
    expect(trial.assistantQuestions.included).toBe(50);
    expect(trial.note).toContain('whole free trial');
  } finally {
    await api.dispose();
    await prisma.credits.deleteMany({ where: { organizationId: org.orgId } });
    await org.remove();
  }
});
