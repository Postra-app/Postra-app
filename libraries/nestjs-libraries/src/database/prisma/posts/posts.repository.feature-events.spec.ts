import { PostsRepository } from './posts.repository';
import { setFeatureEventSink } from '@gitroom/nestjs-libraries/feature-events/feature-events.record';
import { publishFailure } from '@gitroom/nestjs-libraries/feature-events/publish.outcome';

// Whether a customer's post went out is the feature that matters most, and
// it ends in the worker, not in a request: the two places a post's publish
// ends record it in the feature events, with the platform.
describe('publish outcomes in the feature events', () => {
  const events: any[] = [];
  beforeAll(() => setFeatureEventSink((e) => void events.push(e)));
  afterAll(() => setFeatureEventSink(undefined));
  beforeEach(() => (events.length = 0));

  const repositoryWith = (
    row: Record<string, unknown>,
    before: Record<string, unknown> = { state: 'QUEUE', publishedAt: null }
  ) => {
    const update = jest.fn().mockResolvedValue(row);
    const findFirst = jest.fn().mockResolvedValue(before);
    const create = jest.fn().mockResolvedValue({});
    const repository = Object.create(PostsRepository.prototype);
    Object.assign(repository, {
      _post: { model: { post: { update, findFirst } } },
      _errors: { model: { errors: { create } } },
    });
    return repository;
  };

  it('records a published post with how late it went', async () => {
    const due = new Date(Date.now() - 90_000);
    await repositoryWith({
      id: 'p1',
      organizationId: 'org-1',
      parentPostId: null,
      publishDate: due,
      integration: { providerIdentifier: 'linkedin-page' },
    }).updatePost('p1', 'r1', 'https://example.com/1', 'org-1');

    expect(events).toEqual([
      expect.objectContaining({
        feature: 'publish.post',
        outcome: 'ok',
        client: 'system',
        provider: 'linkedin-page',
        organizationId: 'org-1',
      }),
    ]);
    expect(events[0].durationMs).toBeGreaterThanOrEqual(90_000);
  });

  it('counts a publish once although it is recorded twice', async () => {
    await repositoryWith(
      {
        id: 'p1',
        organizationId: 'org-1',
        parentPostId: null,
        integration: { providerIdentifier: 'mastodon' },
      },
      { state: 'PUBLISHED', publishedAt: new Date() }
    ).updatePost('p1', 'r1', 'https://example.com/1', 'org-1');
    expect(events).toEqual([]);
  });

  it('records a comment of a thread apart from the post', async () => {
    await repositoryWith({
      id: 'c1',
      organizationId: 'org-1',
      parentPostId: 'p1',
      publishDate: new Date(),
      integration: { providerIdentifier: 'x' },
    }).updatePost('c1', 'r2', 'https://example.com/2');
    expect(events[0].feature).toBe('publish.comment');
  });

  it('records a failed publish with a code, never the platform text', async () => {
    await repositoryWith({
      id: 'p2',
      organizationId: 'org-2',
      parentPostId: null,
      integration: { providerIdentifier: 'instagram' },
    }).changeState(
      'p2',
      'ERROR',
      { message: 'token abc123 for jane@example.com', cause: { type: 'refresh_token' } },
      [{ id: 'p2' }]
    );
    expect(events).toEqual([
      expect.objectContaining({
        feature: 'publish.post',
        outcome: 'failed',
        code: 'REFRESH_TOKEN',
        provider: 'instagram',
        organizationId: 'org-2',
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain('jane@example.com');
  });

  it('records nothing when a post only moves between other states', async () => {
    await repositoryWith({
      id: 'p3',
      organizationId: 'org-1',
      integration: { providerIdentifier: 'x' },
    }).changeState('p3', 'QUEUE');
    expect(events).toEqual([]);
  });
});

describe('publishFailure', () => {
  it.each([
    ['No Post', 'NO_POST', 'failed'],
    ['Already posted', 'ALREADY_POSTED', 'rejected'],
    ['Refresh channel needed', 'REFRESH_NEEDED', 'failed'],
    ['Channel disabled', 'CHANNEL_DISABLED', 'rejected'],
    [
      'Not sent: your Postra plan is not active. Choose a plan in Billing, then publish this post again.',
      'NO_PLAN',
      'rejected',
    ],
    ["Comment not published: X doesn't let apps post comments.", 'COMMENT_NOT_ALLOWED', 'rejected'],
    ['something the platform said', 'PUBLISH_ERROR', 'failed'],
  ])('%s → %s', (err, code, outcome) => {
    expect(publishFailure(err)).toEqual({ code, outcome });
  });

  it('reads the type of a serialised activity failure', () => {
    expect(
      publishFailure(JSON.stringify({ cause: { type: 'bad_body' } }))
    ).toEqual({ code: 'BAD_BODY', outcome: 'failed' });
    expect(publishFailure({ cause: { type: 'publish unknown!' } })).toEqual({
      code: 'PUBLISH_ERROR',
      outcome: 'failed',
    });
    expect(publishFailure(undefined)).toEqual({
      code: 'PUBLISH_ERROR',
      outcome: 'failed',
    });
  });
});
