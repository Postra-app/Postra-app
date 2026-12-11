jest.mock('isomorphic-dompurify', () => ({
  __esModule: true,
  default: { sanitize: (v: string) => v },
}));
jest.mock('nostr-tools', () => ({
  getPublicKey: jest.fn(),
  Relay: class {},
  finalizeEvent: jest.fn(),
  SimplePool: class {},
}));

import { Prisma } from '@prisma/client';
import { PostActivity } from './post.activity';

// A post whose organisation was deleted (its posts go with it, row and all)
// still had its workflow waiting. On 11 Dec 2026 one woke at its time, found
// no post, and its "No Post" mark threw P2025 three times until the workflow
// failed: an alert-shaped error for a post nobody has any more.
const gone = () =>
  new Prisma.PrismaClientKnownRequestError(
    'No record was found for an update.',
    {
      code: 'P2025',
      clientVersion: 'test',
      meta: { modelName: 'Post', operation: 'an update' },
    }
  );

const build = (changeState: jest.Mock) => {
  const activity = Object.create(PostActivity.prototype) as any;
  Object.assign(activity, { _postService: { changeState } });
  return activity;
};

describe('marking the state of a post', () => {
  it('a post that no longer exists ends quietly instead of failing the workflow', async () => {
    const changeState = jest.fn().mockRejectedValue(gone());
    await expect(
      build(changeState).changeState('p1', 'ERROR', 'No Post')
    ).resolves.toBeUndefined();
    expect(changeState).toHaveBeenCalledTimes(1);
  });

  it('any other database error still fails, so Temporal retries it', async () => {
    const changeState = jest
      .fn()
      .mockRejectedValue(new Error('connection reset'));
    await expect(
      build(changeState).changeState('p1', 'PUBLISHED')
    ).rejects.toThrow('connection reset');
  });
});
