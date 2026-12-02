import { UsersRepository } from './users.repository';

// A link to choose a password is redeemed for the account it names, however
// that account was made. The write used to ask for an account made with a
// password, so an account made with Google or Apple that asked for "Set a
// password" in Settings got "link expired" on a fresh link and never had one.

const repository = (rows: any[]) => {
  const user = {
    updateMany: async ({ where, data }: any) => {
      const hit = rows.filter((r) =>
        Object.entries(where).every(([key, value]) => r[key] === value)
      );
      for (const row of hit) {
        row.password = data.password;
        row.tokenVersion += data.tokenVersion.increment;
      }
      return { count: hit.length };
    },
  };
  return new UsersRepository({ model: { user } } as any, {} as any);
};

describe('redeeming a link to choose a password', () => {
  it.each(['LOCAL', 'GOOGLE', 'APPLE'])(
    'sets it on an account made with %s',
    async (providerName) => {
      const row = { id: 'u1', providerName, password: null as string | null, tokenVersion: 4 };
      expect(await repository([row]).updatePassword('u1', 'Chosen-pass-1!', 4)).toBe(1);
      expect(row.password).toEqual(expect.any(String));
      expect(row.password).not.toBe('Chosen-pass-1!');
      expect(row.tokenVersion).toBe(5);
    }
  );

  it('does nothing when the link was already used', async () => {
    const row = { id: 'u1', providerName: 'GOOGLE', password: null as string | null, tokenVersion: 5 };
    expect(await repository([row]).updatePassword('u1', 'Chosen-pass-1!', 4)).toBe(0);
    expect(row.password).toBeNull();
  });
});
