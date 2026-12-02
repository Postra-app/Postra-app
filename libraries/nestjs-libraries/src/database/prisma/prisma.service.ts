import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { prismaAdapter } from './prisma.adapter';

// The connection (TLS, pool size, wait for a connection) is set up in
// prisma.adapter.ts: since Prisma ORM 7 the client connects through the pg
// driver adapter. scripts/db-migrate.mjs gives the Prisma CLI its own URL.
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    super({ adapter: prismaAdapter() });
  }
  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}

@Injectable()
export class PrismaRepository<T extends keyof PrismaService> {
  public model: Pick<PrismaService, T>;
  constructor(private _prismaService: PrismaService) {
    this.model = this._prismaService;
  }
}

// A list with a relation is two queries for Prisma: the rows, then what they
// point at. A row deleted in between (an account being deleted while the
// list loads) left a required relation empty, and the whole request failed
// with "Inconsistent query result" - a 500. Read inside one snapshot, both
// queries see the same rows. Read-only, so nothing can fail to serialise.
export const readInOneSnapshot = <T>(
  prisma: Pick<PrismaService, '$transaction'>,
  read: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> => prisma.$transaction(read, { isolationLevel: 'RepeatableRead' });

@Injectable()
export class PrismaTransaction {
  public model: Pick<PrismaService, '$transaction'>;
  constructor(private _prismaService: PrismaService) {
    this.model = this._prismaService;
  }
}
