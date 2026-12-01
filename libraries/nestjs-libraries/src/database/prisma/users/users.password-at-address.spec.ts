import { UsersRepository } from './users.repository';

// Signing in with a password: an account made with a password at the address
// wins, as before; without one, an account made with Google or Apple counts
// only once its owner set a password (Settings → Sign-in methods, link by
// mail). An account with no password is never found this way.

const repository = (rows: any[]) => {
  const seen: any[] = [];
  const matches = (row: any, where: any) =>
    (where.providerName === 'LOCAL'
      ? row.providerName === 'LOCAL'
      : where.providerName?.not
        ? row.providerName !== where.providerName.not
        : true) &&
    (where.password?.not === null ? row.password !== null : true) &&
    (typeof where.email === 'string'
      ? row.email === where.email
      : row.email.toLowerCase() === String(where.email?.equals).toLowerCase());
  const user = {
    findFirst: async ({ where }: any) => {
      seen.push(where);
      return rows.find((r) => matches(r, where)) ?? null;
    },
  };
  const r = new UsersRepository(
    { model: { user } } as any,
    {} as any,
    {} as any
  );
  return { r, seen };
};

describe('the account a password signs in to', () => {
  it('an account made with a password wins', async () => {
    const { r } = repository([
      { id: 'g', email: 'me@gmail.com', providerName: 'GOOGLE', password: 'h1' },
      { id: 'l', email: 'me@gmail.com', providerName: 'LOCAL', password: 'h2' },
    ]);
    expect((await r.getUserWithPasswordAtAddress('me@gmail.com'))?.id).toBe('l');
  });

  it('a Google account whose owner set a password', async () => {
    const { r } = repository([
      { id: 'g', email: 'me@gmail.com', providerName: 'GOOGLE', password: 'h1' },
    ]);
    expect((await r.getUserWithPasswordAtAddress('Me@Gmail.com'))?.id).toBe('g');
  });

  it('a Google account without a password is not found', async () => {
    const { r, seen } = repository([
      { id: 'g', email: 'me@gmail.com', providerName: 'GOOGLE', password: null },
    ]);
    expect(await r.getUserWithPasswordAtAddress('me@gmail.com')).toBeNull();
    expect(seen.at(-1).password).toEqual({ not: null });
  });
});
