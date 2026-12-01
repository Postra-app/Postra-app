import { UsersService } from './users.service';

// Settings → Sign-in methods → Remove. The last way in to an account cannot
// be removed, and removing the provider an account was made with also clears
// the account's own providerId, which sign-in still reads after UserIdentity.

type Row = { password: string | null; providerName: string; providerId: string | null };
type Identity = { id: string; provider: string; sub: string };

const service = (user: Row | null, identities: Identity[]) => {
  const calls = { deleted: [] as string[], updated: [] as any[], locked: 0 };
  const tx = {
    $queryRaw: async () => {
      calls.locked += 1;
      return user ? [user] : [];
    },
    userIdentity: {
      findMany: async () => identities,
      delete: async ({ where }: any) => {
        calls.deleted.push(where.id);
      },
    },
    user: {
      update: async (args: any) => {
        calls.updated.push(args);
      },
    },
  };
  const prisma = { $transaction: async (fn: any) => fn(tx) };
  const s = new UsersService({} as any, {} as any, prisma as any);
  return { s, calls };
};

const google: Identity = { id: 'i-g', provider: 'GOOGLE', sub: 'g-1' };
const apple: Identity = { id: 'i-a', provider: 'APPLE', sub: 'a-1' };

describe('removing a sign-in method', () => {
  it('the only way in (no password, one provider) stays', async () => {
    const { s, calls } = service(
      { password: null, providerName: 'GOOGLE', providerId: 'g-1' },
      [google]
    );
    expect(await s.unlinkIdentity('u-1', 'i-g')).toBe('last');
    expect(calls.deleted).toEqual([]);
    expect(calls.updated).toEqual([]);
  });

  it('with a password left, Google goes', async () => {
    const { s, calls } = service(
      { password: 'hash', providerName: 'LOCAL', providerId: null },
      [google]
    );
    expect(await s.unlinkIdentity('u-1', 'i-g')).toBe('removed');
    expect(calls.deleted).toEqual(['i-g']);
    expect(calls.updated).toEqual([]);
  });

  it('with Apple left, Google goes, and the account made with Google forgets its Google id', async () => {
    const { s, calls } = service(
      { password: null, providerName: 'GOOGLE', providerId: 'g-1' },
      [google, apple]
    );
    expect(await s.unlinkIdentity('u-1', 'i-g')).toBe('removed');
    expect(calls.deleted).toEqual(['i-g']);
    expect(calls.updated).toEqual([
      { where: { id: 'u-1' }, data: { providerId: null } },
    ]);
  });

  it("another account's sign-in method is not found", async () => {
    const { s, calls } = service(
      { password: 'hash', providerName: 'LOCAL', providerId: null },
      [google]
    );
    expect(await s.unlinkIdentity('u-1', 'i-someone-else')).toBe('not_found');
    expect(calls.deleted).toEqual([]);
  });

  it('the account row is locked before counting', async () => {
    const { s, calls } = service(
      { password: 'hash', providerName: 'LOCAL', providerId: null },
      [google]
    );
    await s.unlinkIdentity('u-1', 'i-g');
    expect(calls.locked).toBe(1);
  });
});
