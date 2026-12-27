jest.mock('isomorphic-dompurify', () => ({ __esModule: true, default: { sanitize: (v: string) => v } }));
jest.mock('nostr-tools', () => ({ getPublicKey: jest.fn(), Relay: class {}, finalizeEvent: jest.fn(), SimplePool: class {} }));

import {
  PostReviewService,
  reviewContentHash,
} from '@gitroom/nestjs-libraries/database/prisma/post-reviews/post-review.service';

// One mail to whoever made the link, when the client answers.
const parts = [{ integrationId: 'ch', content: 'Hello', image: null }];
const version = reviewContentHash(parts);

const build = (author: any = { user: { email: 'author@example.com', sendSuccessEmails: true } }, publishDate = new Date('2030-07-14T23:30:00.000Z')) => {
  const chain = [{ id: 'p', group: 'g', state: 'DRAFT', publishDate, ...parts[0], integration: { name: 'Shop', providerIdentifier: 'facebook', deletedAt: null } }];
  const row = {
    id: 'r', organizationId: 'org', postId: 'p', status: 'PENDING', contentHash: version, scheduleOnApproval: false,
    createdById: 'user', revokedAt: null, expiresAt: new Date('2031-01-01'), updatedAt: new Date(), organization: { name: 'Shop' },
  };
  const prisma = {
    postReview: { findUnique: jest.fn(async () => row), updateMany: jest.fn(async () => ({ count: 1 })) },
    userOrganization: { findFirst: jest.fn(async (_args: any) => author) },
    $transaction: (fn: any) => fn({ $queryRaw: async () => [{ id: 'p', parentPostId: null, state: 'DRAFT', ...parts[0] }], postReview: prisma.postReview }),
  };
  const notifications = { inAppNotification: jest.fn(async () => undefined), sendEmail: jest.fn(async (..._args: any[]) => true) };
  const service = new PostReviewService(
    prisma as any,
    { getPostsRecursively: async () => chain } as any,
    { getSocialIntegration: () => ({ name: 'Facebook' }) } as any,
    notifications as any
  );
  const answer = (decision: 'approve' | 'changes', note?: string) =>
    service.answer('key', { version, decision, name: 'Sam', note }, async () => undefined);
  return { answer, prisma, sendEmail: notifications.sendEmail };
};

describe('mail to the author when the client answers', () => {
  it('says the post is approved, with the date as it is in the UK', async () => {
    const { answer, prisma, sendEmail } = build();
    await answer('approve');
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0].slice(0, 3)).toEqual([
      'author@example.com',
      'Post approved: Facebook, 15 July',
      'Sam approved your post for Facebook.',
    ]);
    expect(prisma.userOrganization.findFirst.mock.calls[0][0].where).toEqual({ organizationId: 'org', userId: 'user', disabled: false });
  });

  it('carries the notes as text, never as markup', async () => {
    const { answer, sendEmail } = build();
    await answer('changes', '<a href="https://example.com">click</a>');
    expect(sendEmail.mock.calls[0][1]).toBe('Changes asked: Facebook, 15 July');
    expect(sendEmail.mock.calls[0][2]).not.toContain('<a ');
    expect(sendEmail.mock.calls[0][2]).toContain('&lt;a');
  });

  it('keeps to the mail settings for an approval, and always asks for changes', async () => {
    const quiet = { user: { email: 'author@example.com', sendSuccessEmails: false } };
    const approved = build(quiet);
    await approved.answer('approve');
    expect(approved.sendEmail).not.toHaveBeenCalled();
    const changes = build(quiet);
    await changes.answer('changes', 'Not yet');
    expect(changes.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('sends nothing to someone who left the workspace', async () => {
    const { answer, sendEmail } = build(null);
    await answer('approve');
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
