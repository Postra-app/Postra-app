import { AiUsageService } from '@gitroom/nestjs-libraries/database/prisma/ai-usage/ai-usage.service';

const FROM = new Date('2026-12-01T00:00:00.000Z');

const build = (usage: any[] = [], credits: any[] = []) => {
  const prisma = {
    aiUsage: { groupBy: jest.fn(async (_args: any) => usage) },
    credits: { groupBy: jest.fn(async (_args: any) => credits) },
  };
  return { prisma, service: new AiUsageService(prisma as any) };
};

const usageRow = (organizationId: string, unit: string, count: number, input = 0, output = 0) => ({
  organizationId,
  model: 'gpt-5.6-luna',
  unit,
  _sum: { inputAmount: input, cachedAmount: 0, outputAmount: output },
  _count: { _all: count },
});

describe('AI used by each organisation', () => {
  it('gives calls, credits and cost, and zeros to one that used nothing', async () => {
    const { service, prisma } = build(
      [
        usageRow('a', 'tokens', 4, 1_000_000, 1_000_000),
        // Four questions counted for the fair use, not four more calls.
        usageRow('a', 'messages', 4, 4),
      ],
      [{ organizationId: 'a', _sum: { credits: 7 } }]
    );
    const used = await service.perOrganization(['a', 'b'], FROM);

    expect(used.get('a')).toMatchObject({ calls: 4, credits: 7 });
    expect(used.get('a')!.usd).toBeGreaterThan(0);
    expect(used.get('b')).toEqual({ calls: 0, credits: 0, usd: 0 });
    for (const read of [prisma.aiUsage.groupBy, prisma.credits.groupBy]) {
      expect(read.mock.calls[0][0].where).toEqual({
        organizationId: { in: ['a', 'b'] },
        createdAt: { gte: FROM },
      });
    }
  });

  it('asks the database nothing for an empty page', async () => {
    const { service, prisma } = build();
    expect((await service.perOrganization([], FROM)).size).toBe(0);
    expect(prisma.aiUsage.groupBy).not.toHaveBeenCalled();
  });
});
