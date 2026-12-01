import { UsersService } from './users.service';

// Settings → Sign-in methods → Remove. The last way in to an account cannot
// be removed, and removing the provider an account was made with also clears
// the account's own providerId, which sign-in still reads after UserIdentity.

type Row = { email?: string; password: string | null; providerName: string; providerId: string | null };
type Identity = { id: string; provider: string; sub: string };

const service = (user: Row | null, identities: Identity[], elsewhere = false) => {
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
  const repository = { passwordAccountElsewhere: async () => elsewhere };
  const s = new UsersService(repository as any, {} as any, prisma as any);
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

  it('a password that would open another account (one made with a password at the address) is not a way in', async () => {
    const { s, calls } = service(
      { email: 'me@gmail.com', password: 'hash', providerName: 'GOOGLE', providerId: 'g-1' },
      [google],
      true
    );
    expect(await s.unlinkIdentity('u-1', 'i-g')).toBe('last');
    expect(calls.deleted).toEqual([]);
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
