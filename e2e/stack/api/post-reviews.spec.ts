import { APIRequestContext, expect, test } from '@playwright/test';
import { anonymous, createDraft, database, signedIn, throwawayOrg } from '../helpers';

// "Ask for approval": the author makes a link, the client opens it without an
// account and approves the post or asks for changes.

const prisma = database();
let a: APIRequestContext;
let b: APIRequestContext;
let client: APIRequestContext;
test.beforeAll(async () => {
  a = await signedIn('a');
  b = await signedIn('b');
  client = await anonymous();
});
test.afterAll(async () => {
  await Promise.all([a.dispose(), b.dispose(), client.dispose()]);
  await prisma.$disconnect();
});

const unique = (label: string) => `[stack] review ${label} ${Date.now()}-${Math.random()}`;

const askForApproval = async (postId: string, scheduleOnApproval: boolean) => {
  const res = await a.post(`/posts/${postId}/reviews`, { data: { scheduleOnApproval } });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as { id: string; token: string; expiresAt: string };
};
const open = (token: string) => client.post('/public/reviews/open', { data: { token } });
const answer = (token: string, data: Record<string, unknown>) =>
  client.post('/public/reviews/answer', { data: { token, ...data } });
const stateOf = async (id: string) =>
  (await prisma.post.findUniqueOrThrow({ where: { id }, select: { state: true } })).state;

test('the client approves and the draft goes to the queue at its time', async () => {
  const text = unique('approve');
  const post = await createDraft(a, 'a', text);
  const { token } = await askForApproval(post.id, true);

  // Only the key's hash is kept.
  expect(await prisma.postReview.count({ where: { tokenHash: { contains: token } } })).toBe(0);

  const opened = await open(token);
  expect(opened.status()).toBe(200);
  const view = await opened.json();
  expect(view.posts[0].content).toContain(text);
  expect(view).toMatchObject({ status: 'PENDING', changed: false, queued: false, published: false });
  // Nothing the page does not show: no ids of the post, the channel or the workspace.
  expect(JSON.stringify(view)).not.toContain(post.id);
  expect(Object.keys(view).sort()).toEqual(
    ['changed', 'channel', 'note', 'platform', 'posts', 'providerIdentifier', 'publishDate', 'published', 'queued', 'reviewerName', 'scheduleOnApproval', 'status', 'version', 'workspace'].sort()
  );

  // Approved twice (a double click): one answer, the post queued once.
  const [first, second] = await Promise.all([
    answer(token, { version: view.version, decision: 'approve', name: 'Sam' }),
    answer(token, { version: view.version, decision: 'approve', name: 'Sam' }),
  ]);
  expect(first.status()).toBe(200);
  expect(second.status()).toBe(200);
  expect(await stateOf(post.id)).toBe('QUEUE');
  const after = await (await open(token)).json();
  expect(after).toMatchObject({ status: 'APPROVED', reviewerName: 'Sam', queued: true });

  // Changed mind: changes asked take it out of the queue again.
  const changes = await answer(token, { version: view.version, decision: 'changes', note: 'Please use the other photo' });
  expect(changes.status()).toBe(200);
  expect(await changes.json()).toMatchObject({ status: 'CHANGES_REQUESTED', note: 'Please use the other photo' });
  expect(await stateOf(post.id)).toBe('DRAFT');
});

test('the author sees the answer and gets a notification', async () => {
  const post = await createDraft(a, 'a', unique('author sees'));
  expect(await (await a.get(`/posts/${post.id}/reviews`)).json()).toEqual({ review: null });
  const { token } = await askForApproval(post.id, false);
  expect((await (await a.get(`/posts/${post.id}/reviews`)).json()).review).toMatchObject({ status: 'PENDING', changed: false });

  const view = await (await open(token)).json();
  const note = `Please use the other photo ${Date.now()}`;
  await answer(token, { version: view.version, decision: 'changes', name: 'Sam', note });
  expect((await (await a.get(`/posts/${post.id}/reviews`)).json()).review).toMatchObject({
    status: 'CHANGES_REQUESTED',
    reviewerName: 'Sam',
    note,
    changed: false,
  });
  // Not for another workspace.
  expect((await b.get(`/posts/${post.id}/reviews`)).status()).toBe(404);
  const notified = await prisma.notifications.findFirst({ where: { content: { contains: note } } });
  expect(notified?.content).toBe(`Sam asked for changes to your post for Bluesky: "${note}"`);
});

test('changes asked take a queued post out of the queue even with the switch off', async () => {
  const post = await createDraft(a, 'a', unique('queued'));
  await prisma.post.update({ where: { id: post.id }, data: { state: 'QUEUE' } });
  const { token } = await askForApproval(post.id, false);
  const view = await (await open(token)).json();
  expect(view.queued).toBe(true);
  const res = await answer(token, { version: view.version, decision: 'changes', note: 'Not yet' });
  expect(res.status()).toBe(200);
  expect(await stateOf(post.id)).toBe('DRAFT');
});

test('with the switch off an approval only marks the post', async () => {
  const post = await createDraft(a, 'a', unique('mark only'));
  const { token } = await askForApproval(post.id, false);
  const view = await (await open(token)).json();
  const res = await answer(token, { version: view.version, decision: 'approve' });
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ status: 'APPROVED', queued: false });
  expect(await stateOf(post.id)).toBe('DRAFT');
});

test('a wrong, turned-off or expired key and a deleted post all give the same 404', async () => {
  expect((await open('x'.repeat(43))).status()).toBe(404);

  const post = await createDraft(a, 'a', unique('gone'));
  // Opening the window again makes a second link; the one the client may
  // already have keeps working.
  const sent = await askForApproval(post.id, false);
  const current = await askForApproval(post.id, false);
  expect((await open(sent.token)).status()).toBe(200);
  expect((await open(current.token)).status()).toBe(200);

  // Another workspace cannot turn it off; its own author turns off both.
  expect((await b.delete(`/posts/${post.id}/reviews/${current.id}`)).status()).toBe(404);
  expect((await open(current.token)).status()).toBe(200);
  expect((await a.delete(`/posts/${post.id}/reviews/${current.id}`)).status()).toBe(200);
  const offBody = await (await open(current.token)).text();
  expect((await open(current.token)).status()).toBe(404);
  expect((await open(sent.token)).status()).toBe(404);

  const expired = await askForApproval(post.id, false);
  await prisma.postReview.update({
    where: { id: expired.id },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  const expiredRes = await open(expired.token);
  expect(expiredRes.status()).toBe(404);
  expect(await expiredRes.text()).toBe(offBody);

  const deleted = await askForApproval(post.id, false);
  expect((await a.delete(`/posts/${post.group}`)).status()).toBe(200);
  expect((await open(deleted.token)).status()).toBe(404);
  // What the client typed goes with the post.
  expect(await prisma.postReview.count({ where: { postId: post.id } })).toBe(0);
});

test('another workspace cannot ask for approval of the post', async () => {
  const post = await createDraft(a, 'a', unique('foreign'));
  const res = await b.post(`/posts/${post.id}/reviews`, { data: { scheduleOnApproval: true } });
  expect(res.status()).toBe(404);
});

test('a change to the text after the link was sent needs a new answer', async () => {
  const post = await createDraft(a, 'a', unique('changed'));
  const { token } = await askForApproval(post.id, true);
  const seen = await (await open(token)).json();

  await prisma.post.update({ where: { id: post.id }, data: { content: '<p>New text</p>' } });
  const stale = await answer(token, { version: seen.version, decision: 'approve' });
  expect(stale.status()).toBe(409);
  expect((await stale.json()).code).toBe('changed');
  expect(await stateOf(post.id)).toBe('DRAFT');

  const again = await (await open(token)).json();
  expect(again.changed).toBe(true);
  expect(again.posts[0].content).toContain('New text');
  const ok = await answer(token, { version: again.version, decision: 'approve' });
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toMatchObject({ status: 'APPROVED', changed: false });

  // Moving it to another hour keeps the approval.
  await prisma.post.update({
    where: { id: post.id },
    data: { publishDate: new Date(Date.now() + 3 * 86_400_000) },
  });
  expect(await (await open(token)).json()).toMatchObject({ status: 'APPROVED', changed: false });
});

test('a time already past is not published at once', async () => {
  const post = await createDraft(a, 'a', unique('past'));
  const { token } = await askForApproval(post.id, true);
  await prisma.post.update({
    where: { id: post.id },
    data: { publishDate: new Date(Date.now() - 3_600_000) },
  });
  const view = await (await open(token)).json();
  const res = await answer(token, { version: view.version, decision: 'approve' });
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ status: 'APPROVED', queued: false });
  expect(await stateOf(post.id)).toBe('DRAFT');
});

test('on a trial with its 15 posts used, an approved post stays a draft', async () => {
  const org = await throwawayOrg(prisma, { tier: 'PRO', totalChannels: 2, channels: 1, isTrailing: true });
  try {
    const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);
    const save = (content: string, state: 'DRAFT' | 'QUEUE') =>
      prisma.post.create({
        data: {
          organizationId: org.orgId,
          integrationId: org.channelIds[0],
          publishDate: inDays(1),
          group: `${org.orgId}-${content}`,
          settings: '{}',
          image: '[]',
          content,
          state,
        },
      });
    const approve = async (content: string) => {
      const draft = await save(content, 'DRAFT');
      const asked = await org.api.post(`/posts/${draft.id}/reviews`, { data: { scheduleOnApproval: true } });
      expect(asked.status(), await asked.text()).toBe(201);
      const { token } = await asked.json();
      const view = await (await open(token)).json();
      const res = await answer(token, { version: view.version, decision: 'approve' });
      expect(res.status()).toBe(200);
      return { ...(await res.json()), state: await stateOf(draft.id) };
    };
    for (let i = 0; i < 14; i++) await save(`scheduled ${i}`, 'QUEUE');
    // The fifteenth still goes to the queue, the next one does not.
    expect(await approve('fifteenth')).toMatchObject({ status: 'APPROVED', queued: true, state: 'QUEUE' });
    expect(await approve('sixteenth')).toMatchObject({ status: 'APPROVED', queued: false, state: 'DRAFT' });
  } finally {
    await org.remove();
  }
});

test('a published post can no longer be answered', async () => {
  const post = await createDraft(a, 'a', unique('published'));
  const { token } = await askForApproval(post.id, false);
  const view = await (await open(token)).json();
  await prisma.post.update({ where: { id: post.id }, data: { state: 'PUBLISHED' } });
  expect(await (await open(token)).json()).toMatchObject({ published: true });
  const res = await answer(token, { version: view.version, decision: 'changes', note: 'Too late' });
  expect(res.status()).toBe(409);
  expect((await res.json()).code).toBe('published');
});

test('the list for the calendar says who waits and what the client answered', async () => {
  const signs = async (api: APIRequestContext) => {
    const res = await api.get('/posts/reviews');
    expect(res.status()).toBe(200);
    return (await res.json()) as { postId: string; status: string; reviewerName: string | null; note: string | null }[];
  };
  const post = await createDraft(a, 'a', unique('signs'));
  const of = async () => (await signs(a)).find((s) => s.postId === post.id);
  expect(await of()).toBeUndefined();

  const { token } = await askForApproval(post.id, false);
  expect(await of()).toEqual({ postId: post.id, status: 'PENDING', reviewerName: null, note: null });

  const view = await (await open(token)).json();
  await answer(token, { version: view.version, decision: 'changes', name: 'Sam', note: 'Use the other photo' });
  expect(await of()).toEqual({
    postId: post.id,
    status: 'CHANGES_REQUESTED',
    reviewerName: 'Sam',
    note: 'Use the other photo',
  });
  expect((await signs(b)).some((s) => s.postId === post.id)).toBe(false);

  // The post is changed: the answer no longer stands for what it says.
  await prisma.post.update({ where: { id: post.id }, data: { content: unique('signs, new text') } });
  expect(await of()).toMatchObject({ status: 'PENDING', reviewerName: null, note: null });

  // Out already: the calendar shows it as published, not as approved.
  await prisma.post.update({ where: { id: post.id }, data: { state: 'PUBLISHED' } });
  expect(await of()).toBeUndefined();
});
