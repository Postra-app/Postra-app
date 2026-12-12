import { PostsRepository } from './posts.repository';

// A post that failed and was then published again kept the old error next to
// its link: the calendar hides it, but the API and the assistant read a
// published post with "Failed to parse URL…" on it.
describe('a post published after a failure', () => {
  it('no longer carries the error of the failed attempt', async () => {
    const update = jest.fn().mockResolvedValue({});
    const repository = Object.create(PostsRepository.prototype);
    const findFirst = jest.fn().mockResolvedValue({ state: 'QUEUE', publishedAt: null });
    Object.assign(repository, { _post: { model: { post: { update, findFirst } } } });

    const before = Date.now();
    await repository.updatePost('post-1', 'release-1', 'https://example.com/p/1', 'org-1');

    expect(update).toHaveBeenCalledWith({
      where: { id: 'post-1', organizationId: 'org-1' },
      data: {
        state: 'PUBLISHED',
        releaseURL: 'https://example.com/p/1',
        releaseId: 'release-1',
        publishedAt: expect.any(Date),
        error: null,
      },
      include: { integration: { select: { providerIdentifier: true } } },
    });
    // When it went out, not when it was due (upstream ec6dddc51).
    expect(update.mock.calls[0][0].data.publishedAt.getTime()).toBeGreaterThanOrEqual(before);
  });
});

// The publish activity records the platform's answer, and the workflow
// records it again as a second chance. The second call moved publishedAt to
// its own later time, so the daily check read posts as later than they were.
describe('the second record of the same publish', () => {
  it('keeps the time the post really went out', async () => {
    const wentOut = new Date(Date.now() - 30_000);
    const update = jest.fn().mockResolvedValue({});
    const findFirst = jest
      .fn()
      .mockResolvedValue({ state: 'PUBLISHED', publishedAt: wentOut });
    const repository = Object.create(PostsRepository.prototype);
    Object.assign(repository, { _post: { model: { post: { update, findFirst } } } });

    await repository.updatePost('post-1', 'release-1', 'https://example.com/p/1', 'org-1');

    expect(update.mock.calls[0][0].data.publishedAt).toBe(wentOut);
  });
});
