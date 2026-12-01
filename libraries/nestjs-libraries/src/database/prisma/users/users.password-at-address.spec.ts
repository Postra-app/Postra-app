import { UsersRepository } from './users.repository';

// Signing in with a password: an account made with a password at the address
// wins, as before; without one, an account made with Google or Apple counts
// only once its owner set a password (Settings → Sign-in methods, link by
// mail). An account with no password is never found this way.

// Postgres compares `mode: 'insensitive'` with ILIKE, where "_" and "%" in
// the value stand for any character.
const ilike = (value: string, pattern: string) =>
  new RegExp(
    '^' +
      pattern
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/_/g, '.')
        .replace(/%/g, '.*') +
      '$',
    'i'
  ).test(value);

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
      : ilike(row.email, String(where.email?.equals)));
  const user = {
    findFirst: async ({ where }: any) => {
      seen.push(where);
      return rows.find((r) => matches(r, where)) ?? null;
    },
    findMany: async ({ where }: any) => {
      seen.push(where);
      return rows.filter((r) => matches(r, where));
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

  it('an address saved before sign-up lower-cased addresses, in another case', async () => {
    const { r } = repository([
      { id: 'g', email: 'Me@Example.com', providerName: 'GOOGLE', password: 'h1' },
    ]);
    expect((await r.getUserWithPasswordAtAddress('me@example.com'))?.id).toBe('g');
  });

  it('a pattern in the address matches nothing ("_" is not any character)', async () => {
    const { r } = repository([
      { id: 'g', email: 'victim@example.com', providerName: 'GOOGLE', password: 'h1' },
    ]);
    expect(await r.getUserWithPasswordAtAddress('v_ctim@example.com')).toBeNull();
  });

  it('a Google account without a password is not found', async () => {
    const { r, seen } = repository([
      { id: 'g', email: 'me@gmail.com', providerName: 'GOOGLE', password: null },
    ]);
    expect(await r.getUserWithPasswordAtAddress('me@gmail.com')).toBeNull();
    expect(seen.at(-1).password).toEqual({ not: null });
  });
});
