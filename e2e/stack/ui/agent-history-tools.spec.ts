import { randomUUID } from 'node:crypto';
import { expect, Request, test } from '@playwright/test';
import { database } from '../helpers';
import { USERS } from '../seed';

// A chat opened straight from its address (or after a reload) showed only the
// greeting, and the history it did load stopped at ten messages. The chat in
// which the agent had opened a post in Create Post is the case from use. Its answers there are a call of the browser's
// manualPosting tool with no text, saved the way Mastra keeps them (format 2,
// a reasoning part and a tool-invocation part in the "call" state). This
// thread is built in that shape, twelve messages long; every turn with text
// must come back, the last one included.
test('a chat with an opened post shows its messages when opened again', async ({ page }) => {
  const prisma = database();
  const org = await prisma.organization.findFirstOrThrow({ where: { name: USERS.a.org } });
  const thread = randomUUID();
  const start = Date.now() - 60 * 60_000;
  const at = (minutes: number) => new Date(start + minutes * 60_000);
  const text = (t: string, minutes: number) => ({
    format: 2,
    parts: [{ type: 'text', text: t, createdAt: at(minutes).getTime() }],
    content: t,
  });
  const reasoning = (minutes: number) => ({
    type: 'reasoning',
    reasoning: '',
    details: [{ type: 'text', text: '' }],
    createdAt: at(minutes).getTime(),
  });
  const openPost = (minutes: number) => ({
    format: 2,
    parts: [
      reasoning(minutes),
      {
        type: 'tool-invocation',
        toolInvocation: {
          state: 'call',
          toolCallId: `call_${minutes}`,
          toolName: 'manualPosting',
          args: { list: [{ integrationId: 'x', date: '2031-01-06T10:00:00.000Z', settings: {}, posts: [{ content: '', attachments: [] }] }] },
        },
        createdAt: at(minutes).getTime(),
      },
    ],
    metadata: { modelId: 'gpt-test', provider: 'openai.responses' },
  });
  const answer = (t: string, minutes: number) => ({
    format: 2,
    parts: [reasoning(minutes), { type: 'step-start' }, { type: 'text', text: t, createdAt: at(minutes).getTime() }],
    metadata: { modelId: 'gpt-test', provider: 'openai.responses' },
    content: t,
  });
  const turns: [string, object][] = [
    ['user', text('Picture for a Christmas post', 1)],
    ['assistant', answer('Here is your Christmas picture.', 2)],
    ['user', text('Open it in Create Post', 3)],
    ['assistant', openPost(4)],
    ['user', text('Make the text shorter', 5)],
    ['assistant', answer('Shorter text is ready.', 6)],
    ['user', text('Add two hashtags', 7)],
    ['assistant', answer('Two hashtags added.', 8)],
    ['user', text('Post it on Friday', 9)],
    ['assistant', answer('Friday it is.', 10)],
    ['user', text('And on Sunday too', 11)],
    ['assistant', answer('Sunday added as well.', 12)],
  ];
  await prisma.$executeRaw`INSERT INTO mastra_threads (id, "resourceId", title, metadata, "createdAt", "updatedAt") VALUES (${thread}, ${org.id}, 'History with a post', '{}', ${at(0)}, ${at(6)})`;
  for (const [i, [role, content]] of turns.entries()) {
    await prisma.$executeRaw`INSERT INTO mastra_messages (id, thread_id, content, role, type, "createdAt", "resourceId") VALUES (${randomUUID()}, ${thread}, ${JSON.stringify(content)}, ${role}, 'v2', ${at(i + 1)}, ${org.id})`;
  }
  try {
    await page.goto(`/agents/${thread}`);
    const chat = page.locator('.copilotKitMessages');
    for (const line of ['Picture for a Christmas post', 'Here is your Christmas picture.', 'Open it in Create Post', 'Make the text shorter', 'Shorter text is ready.', 'And on Sunday too', 'Sunday added as well.']) {
      await expect(chat.getByText(line), line).toBeVisible({ timeout: 15_000 });
    }
    // Still there once the chat has connected to the thread.
    await page.waitForTimeout(3_000);
    await expect(chat.getByText('Picture for a Christmas post')).toBeVisible();
    await expect(chat.getByText('Sunday added as well.')).toBeVisible();
  } finally {
    await prisma.$executeRaw`DELETE FROM mastra_messages WHERE thread_id = ${thread}`;
    await prisma.$executeRaw`DELETE FROM mastra_threads WHERE id = ${thread}`;
    await prisma.$disconnect();
  }
});

// The history can arrive after the person has already asked something new in
// the chat. It goes in front of that question instead of replacing it.
test('a question asked before the history arrives stays, after the history', async ({ page, browserName }) => {
  test.setTimeout(90_000);
  const prisma = database();
  const org = await prisma.organization.findFirstOrThrow({ where: { name: USERS.a.org } });
  const thread = randomUUID();
  const at = new Date(Date.now() - 10 * 60_000);
  const old = { format: 2, parts: [{ type: 'text', text: 'An older question' }], content: 'An older question' };
  await prisma.$executeRaw`INSERT INTO mastra_threads (id, "resourceId", title, metadata, "createdAt", "updatedAt") VALUES (${thread}, ${org.id}, 'Late history', '{}', ${at}, ${at})`;
  await prisma.$executeRaw`INSERT INTO mastra_messages (id, thread_id, content, role, type, "createdAt", "resourceId") VALUES (${randomUUID()}, ${thread}, ${JSON.stringify(old)}, 'user', 'v2', ${at}, ${org.id})`;
  // A slower processor widens the moment in which the question used to go out
  // ahead of the history. Only Chromium can be slowed down this way; the other
  // engines ask at their own speed.
  const calls = (method: string) => (request: Request) =>
    request.url().includes('/copilot/agent') && !!request.postData()?.includes(`"${method}"`);
  if (browserName === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  }
  const asked = page.waitForRequest(calls('agent/run'), { timeout: 60_000 });
  try {
    await page.goto(`/agents/${thread}`);
    const chat = page.locator('.copilotKitMessages');
    const question = `New question ${Date.now()}`;
    const input = page.getByPlaceholder(/Write your (post|message)/);
    await input.fill(question);
    await input.press('Enter');
    // The question goes out with the history in front of it.
    const sent = JSON.parse((await asked).postData() ?? '{}').body.messages;
    expect(sent).toHaveLength(2);
    await expect(chat.getByText(question)).toBeVisible({ timeout: 15_000 });
    await expect(chat.getByText('An older question')).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(2_000);
    await expect(chat.getByText(question)).toBeVisible();
    // Older first.
    const text = await chat.innerText();
    expect(text.indexOf('An older question')).toBeLessThan(text.indexOf(question));
  } finally {
    await prisma.$executeRaw`DELETE FROM mastra_messages WHERE thread_id = ${thread}`;
    await prisma.$executeRaw`DELETE FROM mastra_threads WHERE id = ${thread}`;
    await prisma.$disconnect();
  }
});
