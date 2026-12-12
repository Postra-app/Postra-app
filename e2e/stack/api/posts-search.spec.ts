import { randomUUID } from 'crypto';
import { APIRequestContext, expect, test } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { channelOf, database, signedIn } from '../helpers';
import { USERS } from '../seed';

// Search in the calendar (upstream 52ccf484e, d34fca248, c00481725,
// 8463b05e0): GET /posts/search finds posts by their text in any week.
//
// The posts are written straight to the database, as drafts, so they can carry
// any content, date and state without going through the composer.

let prisma: PrismaClient;
let a: APIRequestContext;
let b: APIRequestContext;
let org: string;
// Per worker: the clean-up below must not reach another worker's posts.
const tag = `srch${randomUUID().slice(0, 8)}`;

type Row = { content: string; integrationId?: string; daysAhead?: number; parentPostId?: string; group?: string };
const add = (row: Row) =>
  prisma.post.create({
    data: {
      state: 'DRAFT',
      organizationId: org,
      integrationId: row.integrationId ?? channelOf('a'),
      group: row.group ?? `${tag}-${randomUUID()}`,
      parentPostId: row.parentPostId,
      publishDate: new Date(Date.UTC(2031, 0, 1) + (row.daysAhead ?? 0) * 86_400_000),
      content: row.content,
    },
    select: { id: true, group: true },
  });
const search = async (who: APIRequestContext, query: Record<string, string>) => {
  const res = await who.get(`/posts/search?${new URLSearchParams(query)}`);
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as {
    posts: { id: string; content: string; integration: { id: string } }[];
    hasMore: boolean;
    cursor: number;
  };
};
const ids = (r: Awaited<ReturnType<typeof search>>) => r.posts.map((p) => p.id);

test.beforeAll(async () => {
  prisma = database();
  a = await signedIn('a');
  b = await signedIn('b');
  org = (
    await prisma.integration.findUniqueOrThrow({
      where: { id: channelOf('a') },
      select: { organizationId: true },
    })
  ).organizationId;
});
test.afterAll(async () => {
  await prisma.post.deleteMany({ where: { group: { startsWith: tag } } });
  await prisma.$disconnect();
  await a.dispose();
  await b.dispose();
});

test('finds a post by a word, whatever the case, and nobody else does', async () => {
  const post = await add({ content: `<p>Autumn ${tag}Offer in the shop</p>` });
  const found = await search(a, { keywords: `  ${tag}oFFer ` });
  expect(ids(found)).toEqual([post.id]);
  expect(found.hasMore).toBe(false);
  expect(ids(await search(b, { keywords: `${tag}Offer` }))).toEqual([]);
});

test('a word in a reply of a thread finds the post it belongs to, once', async () => {
  const group = `${tag}-thread`;
  const first = await add({ content: '<p>The first post</p>', group });
  await add({ content: `<p>${tag}Reply one</p>`, group, parentPostId: first.id });
  await add({ content: `<p>${tag}Reply two</p>`, group, parentPostId: first.id });
  const found = await search(a, { keywords: `${tag}Reply` });
  expect(ids(found)).toEqual([first.id]);
  expect(found.posts[0].content).toBe('<p>The first post</p>');
});

test('characters with a meaning of their own are searched as they are', async () => {
  const percent = await add({ content: `<p>${tag}Sale 50% off</p>` });
  await add({ content: `<p>${tag}Sale 500 pieces off</p>` });
  expect(ids(await search(a, { keywords: `${tag}Sale 50% off` }))).toEqual([percent.id]);

  const under = await add({ content: `<p>${tag}a_b</p>` });
  await add({ content: `<p>${tag}axb</p>` });
  expect(ids(await search(a, { keywords: `${tag}a_b` }))).toEqual([under.id]);

  // The editor stores & < > as entities.
  const amp = await add({ content: `<p>${tag} Fish &amp; Chips &lt;3</p>` });
  expect(ids(await search(a, { keywords: `${tag} fish & chips <3` }))).toEqual([amp.id]);
});

test('a phrase is found whatever stands between its words', async () => {
  const made: string[] = [];
  for (const content of [
    `<p>${tag}Between hello <strong>world</strong></p>`,
    `<p>${tag}Between&nbsp;hello&nbsp;world</p>`,
    `<p>${tag}Between hello</p><p>world</p>`,
    `<p>${tag}Between <em>hello</em><br>world</p>`,
  ]) {
    made.push((await add({ content, daysAhead: made.length })).id);
  }
  // The same words in another order are another phrase.
  await add({ content: `<p>${tag}Between world hello</p>` });
  expect(ids(await search(a, { keywords: `${tag}Between hello  world` }))).toEqual(made.reverse());

  const quotes = await add({ content: `<p>${tag}Quote &quot;it&#39;s open&quot;</p>` });
  expect(ids(await search(a, { keywords: `${tag}Quote "it's open"` }))).toEqual([quotes.id]);
});

test('a cursor past any list and a NUL in the words are not server errors', async () => {
  const far = await a.get('/posts/search?keywords=hello&cursor=99999999999999999999');
  expect(far.status()).toBe(400);
  expect((await a.get('/posts/search?keywords=hello&cursor=1000000000')).status()).toBe(200);
  expect((await a.get('/posts/search?keywords=hel%00lo')).status()).toBe(200);
});

test('markup is not text: "strong" does not find every bold post', async () => {
  const bold = await add({ content: `<p><strong>${tag}Bold</strong></p>` });
  expect(ids(await search(a, { keywords: `${tag}Bold` }))).toEqual([bold.id]);
  expect(ids(await search(a, { keywords: `strong>${tag}Bold` }))).toEqual([]);
});

test('dates and channels narrow the search', async () => {
  const mastodon = USERS.a.mastodon.id;
  const early = await add({ content: `<p>${tag}Narrow</p>`, daysAhead: 10 });
  const late = await add({ content: `<p>${tag}Narrow</p>`, daysAhead: 20, integrationId: mastodon });
  const keywords = `${tag}Narrow`;
  expect(ids(await search(a, { keywords }))).toEqual([late.id, early.id]);
  expect(ids(await search(a, { keywords, endDate: '2031-01-15T00:00:00Z' }))).toEqual([early.id]);
  expect(ids(await search(a, { keywords, startDate: '2031-01-15T00:00:00Z' }))).toEqual([late.id]);
  expect(ids(await search(a, { keywords, integrations: mastodon }))).toEqual([late.id]);
  expect(ids(await search(a, { keywords, integrations: '' })), 'no channel ticked').toEqual([]);
});

test('25 posts come in two pages, none twice and none lost', async () => {
  const made: string[] = [];
  for (let i = 0; i < 25; i++) {
    made.push((await add({ content: `<p>${tag}Page ${i}</p>`, daysAhead: 100 + i })).id);
  }
  const one = await search(a, { keywords: `${tag}Page` });
  expect(one.posts.length).toBe(20);
  expect(one.hasMore).toBe(true);
  const two = await search(a, { keywords: `${tag}Page`, cursor: String(one.cursor) });
  expect(two.posts.length).toBe(5);
  expect(two.hasMore).toBe(false);
  expect([...ids(one), ...ids(two)]).toEqual([...made].reverse());
});

test('a deleted post is not found; one letter is not a search', async () => {
  const gone = await add({ content: `<p>${tag}Gone</p>` });
  await prisma.post.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
  expect(ids(await search(a, { keywords: `${tag}Gone` }))).toEqual([]);
  expect((await a.get('/posts/search?keywords=x')).status()).toBe(400);
  expect((await a.get('/posts/search')).status()).toBe(400);
});
