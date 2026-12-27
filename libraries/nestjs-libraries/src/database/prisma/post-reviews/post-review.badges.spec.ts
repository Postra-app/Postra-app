import { PostReviewService, reviewContentHash } from './post-review.service';

const part = {
  id: 'post',
  integrationId: 'channel',
  content: 'Now',
  image: '[]',
  parentPostId: null as string | null,
};
const link = (over: Record<string, unknown>) => ({
  postId: 'post',
  status: 'PENDING',
  reviewerName: null,
  note: null,
  contentHash: 'before the edit',
  revokedAt: null,
  expiresAt: new Date(Date.now() + 60_000),
  post: { group: 'group' },
  ...over,
});
const badges = (reviews: unknown[]) =>
  new (PostReviewService as any)({
    postReview: { findMany: async () => reviews },
    post: { findMany: async () => [part] },
  }).upcoming('org');

describe('what the calendar shows about the approval of a post', () => {
  const oldAnswer = { status: 'APPROVED', reviewerName: 'Sam' };

  it.each([
    ['revoked', { revokedAt: new Date() }],
    ['expired', { expiresAt: new Date(Date.now() - 60_000) }],
  ])('waits on the new link when the answer on a %s one no longer counts', async (_, dead) => {
    expect(
      await badges([
        link({ ...oldAnswer, ...dead }),
        link({ contentHash: reviewContentHash([part] as any) }),
      ])
    ).toEqual([{ postId: 'post', status: 'PENDING', reviewerName: null, note: null }]);
  });

  it('shows one answer per post, and it stays after its link is closed', async () => {
    const answer = link({
      ...oldAnswer,
      contentHash: reviewContentHash([part] as any),
      revokedAt: new Date(),
    });
    expect(await badges([answer, link({})])).toEqual([
      { postId: 'post', status: 'APPROVED', reviewerName: 'Sam', note: null },
    ]);
  });
});
