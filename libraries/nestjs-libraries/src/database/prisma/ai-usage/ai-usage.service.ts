import { Injectable } from '@nestjs/common';
import { PrismaService } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import {
  AiUsageEvent,
  setAiUsageSink,
} from '@gitroom/nestjs-libraries/services/ai-usage.record';

import { registerAiCostGauge } from '@gitroom/nestjs-libraries/ai-cost/ai-cost.metric';

@Injectable()
export class AiUsageService {
  constructor(private _prisma: PrismaService) {
    // Plug the module-level recorder into Prisma. Fire-and-forget: metering
    // must never slow down or fail an AI call.
    setAiUsageSink((event: AiUsageEvent) => {
      this._prisma.aiUsage
        .create({
          data: {
            organizationId: event.organizationId ?? null,
            engine: event.engine,
            model: event.model,
            unit: event.unit ?? 'tokens',
            inputAmount: Math.max(0, Math.round(event.inputAmount ?? 0)),
            outputAmount: Math.max(0, Math.round(event.outputAmount ?? 0)),
            cachedAmount: Math.max(0, Math.round(event.cachedAmount ?? 0)),
          },
        })
        .catch(() => {});
    });
    // Early warning before the provider's hard limit: the Grafana rule
    // "AI cost over the last 24 hours" reads this gauge (ai-cost.metric.ts).
    registerAiCostGauge(async (since) =>
      (
        await this._prisma.aiUsage.groupBy({
          by: ['model', 'unit'],
          where: { createdAt: { gte: since } },
          _sum: { inputAmount: true, cachedAmount: true, outputAmount: true },
        })
      ).map((r) => ({
        model: r.model,
        unit: r.unit,
        inputAmount: r._sum.inputAmount,
        cachedAmount: r._sum.cachedAmount,
        outputAmount: r._sum.outputAmount,
      }))
    );
  }

  // Questions asked to the assistant since `from` — the unit of its monthly
  // fair use (pricing.agent_messages).
  async agentMessagesSince(organizationId: string, from: Date) {
    // A row can count several questions (an MCP batch).
    const sum = await this._prisma.aiUsage.aggregate({
      where: {
        organizationId,
        engine: 'agent',
        unit: 'messages',
        createdAt: { gte: from },
      },
      _sum: { inputAmount: true },
    });
    return sum._sum.inputAmount ?? 0;
  }

  summary(from: Date, to: Date) {
    return Promise.all([
      this._prisma.aiUsage.groupBy({
        by: ['engine', 'model', 'unit'],
        where: { createdAt: { gte: from, lte: to } },
        _sum: { inputAmount: true, outputAmount: true, cachedAmount: true },
        _count: { _all: true },
      }),
      this._prisma.aiUsage.groupBy({
        by: ['organizationId'],
        where: { createdAt: { gte: from, lte: to }, unit: 'tokens' },
        _sum: { inputAmount: true, outputAmount: true },
        orderBy: [{ _sum: { outputAmount: 'desc' } }],
        take: 10,
      }),
    ]);
  }
}
