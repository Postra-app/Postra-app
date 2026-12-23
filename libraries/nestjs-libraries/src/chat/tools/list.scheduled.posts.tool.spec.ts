import {
  ListScheduledPostsTool,
  POSTS_PAGE_SIZE,
} from '@gitroom/nestjs-libraries/chat/tools/list.scheduled.posts.tool';

// A calendar as the posts service hands it over: in no particular order.
const calendar = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `p${String(i).padStart(3, '0')}`,
    group: `g${i}`,
    // Two posts share every minute, so the order needs the id as well.
    publishDate: new Date(Date.UTC(2027, 0, 1, 9, Math.floor(i / 2))),
    state: 'QUEUE',
    error: null,
    content: `<p>Post ${i}</p>`,
    releaseURL: null,
    integration: { name: 'Shop', providerIdentifier: 'bluesky' },
  })).reverse();

const run = async (count: number, input: Record<string, unknown> = {}) => {
  const asked: unknown[] = [];
  const tool = new ListScheduledPostsTool({
    getPosts: async (_org: string, query: unknown) => {
      asked.push(query);
      return calendar(count);
    },
  } as never).run();
  const context = new Map<string, unknown>([
    ['organization', JSON.stringify({ id: 'org_1' })],
  ]);
  const answer = (await tool.execute!(
    { startDate: null, endDate: null, ...input } as never,
    { requestContext: context } as never
  )) as {
    output: { id: string; date: string }[];
    total: number;
    page: number;
    pages: number;
  };
  return { answer, asked };
};

describe('the list of posts the assistant and MCP clients read', () => {
  it('a short calendar comes whole, on one page, in publish order', async () => {
    const { answer } = await run(3);
    expect(answer.output.map((p) => p.id)).toEqual(['p000', 'p001', 'p002']);
    expect(answer).toMatchObject({ total: 3, page: 1, pages: 1 });
  });

  // Upstream PR #2109: a busy workspace answered with every post of the
  // window at once, which is more than a model reads in one go.
  it('a long calendar comes one page at a time, and says how much there is', async () => {
    const first = (await run(120)).answer;
    expect(first.output).toHaveLength(POSTS_PAGE_SIZE);
    expect(first).toMatchObject({ total: 120, page: 1, pages: 3 });
    expect(first.output[0].id).toBe('p000');

    const last = (await run(120, { page: 3 })).answer;
    expect(last.output).toHaveLength(120 - 2 * POSTS_PAGE_SIZE);
    expect(last.output[last.output.length - 1].id).toBe('p119');
    expect(last).toMatchObject({ total: 120, page: 3, pages: 3 });
  });

  it('the pages do not overlap and miss nothing', async () => {
    const ids: string[] = [];
    for (const page of [1, 2, 3]) {
      ids.push(...(await run(120, { page })).answer.output.map((p) => p.id));
    }
    expect(new Set(ids).size).toBe(120);
    expect(ids).toEqual([...ids].sort());
  });

  it('a page past the end is empty and still says how many pages there are', async () => {
    const { answer } = await run(120, { page: 9 });
    expect(answer.output).toEqual([]);
    expect(answer).toMatchObject({ total: 120, page: 9, pages: 3 });
  });

  it('a client that sends no page, or null, gets the first one', async () => {
    for (const page of [undefined, null]) {
      const { answer } = await run(120, { page });
      expect(answer.page).toBe(1);
      expect(answer.output[0].id).toBe('p000');
    }
  });

  it('the page is not part of the question to the posts service', async () => {
    const { asked } = await run(3, {
      startDate: '2027-01-01T00:00:00.000Z',
      endDate: '2027-01-31T00:00:00.000Z',
      page: 2,
    });
    expect(asked).toEqual([
      { startDate: '2027-01-01T00:00:00.000Z', endDate: '2027-01-31T00:00:00.000Z' },
    ]);
  });
});
