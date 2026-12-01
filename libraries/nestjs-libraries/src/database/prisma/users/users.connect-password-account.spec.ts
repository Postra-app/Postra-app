import { UsersService } from './users.service';

// Google or Apple proved the address of an account with a password. Whether
// the account was confirmed decides between "connect" and "hand it to the
// owner of the address" (password removed). Read before the lock, an
// activation a moment earlier was undone; done in two steps, a failed
// connection left an account with its password removed and no way in.

const service = (
  activated: boolean,
  options: { existing?: string; createFails?: boolean } = {}
) => {
  const order: string[] = [];
  const tx = {
    $queryRaw: async () => {
      order.push('lock');
      return [{ activated }];
    },
    userIdentity: {
      findUnique: async () =>
        options.existing ? { userId: options.existing } : null,
      create: async () => {
        order.push('connect');
        if (options.createFails) throw new Error('insert failed');
      },
    },
    user: {
      update: async (args: any) => {
        order.push(`take-over:${JSON.stringify(args.data)}`);
      },
    },
  };
  let inTransaction = 0;
  const prisma = {
    $transaction: async (fn: any) => {
      inTransaction += 1;
      return fn(tx);
    },
  };
  const s = new UsersService({} as any, {} as any, prisma as any);
  return { s, order, transactions: () => inTransaction };
};

describe('connecting Google or Apple to an account with a password', () => {
  it('a confirmed account: connected, its password kept', async () => {
    const { s, order } = service(true);
    expect(await s.connectToPasswordAccount('u-1', 'GOOGLE' as any, 'g-1', 'a@gmail.com')).toEqual({
      wasConfirmed: true,
      connected: true,
    });
    expect(order).toEqual(['lock', 'connect']);
  });

  it('an unconfirmed account: handed over and connected, in one transaction after the lock', async () => {
    const { s, order, transactions } = service(false);
    expect(await s.connectToPasswordAccount('u-1', 'GOOGLE' as any, 'g-1', 'a@gmail.com')).toEqual({
      wasConfirmed: false,
      connected: true,
    });
    expect(transactions()).toBe(1);
    expect(order[0]).toBe('lock');
    expect(order[1]).toContain('"password":null');
    expect(order[2]).toBe('connect');
  });

  it('a failed connection fails the transaction (the take-over is rolled back with it)', async () => {
    const { s } = service(false, { createFails: true });
    await expect(
      s.connectToPasswordAccount('u-1', 'GOOGLE' as any, 'g-1', 'a@gmail.com')
    ).rejects.toThrow('insert failed');
  });

  it('already connected to this account (two sign-ins at once): nothing changes', async () => {
    const { s, order } = service(false, { existing: 'u-1' });
    expect(await s.connectToPasswordAccount('u-1', 'GOOGLE' as any, 'g-1', 'a@gmail.com')).toEqual({
      wasConfirmed: false,
      connected: false,
    });
    expect(order).toEqual(['lock']);
  });

  it('connected to another account: refused, nothing changes', async () => {
    const { s, order } = service(false, { existing: 'u-2' });
    await expect(
      s.connectToPasswordAccount('u-1', 'GOOGLE' as any, 'g-1', 'a@gmail.com')
    ).rejects.toThrow('another account');
    expect(order).toEqual(['lock']);
  });
});
