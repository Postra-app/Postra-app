import { AgentToolInterface } from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';

const counted = z.object({
  included: z.number(),
  used: z.number(),
  left: z.number(),
});

// "How many AI images can I still make this month?" The assistant had no way
// to see it and sent people to the settings. Read-only: the numbers Billing
// shows, nothing is spent.
@Injectable()
export class AiAllowanceTool implements AgentToolInterface {
  constructor(private _subscriptionService: SubscriptionService) {}
  name = 'aiAllowanceTool';

  run() {
    return createTool({
      id: 'aiAllowanceTool',
      description: `Tells how much AI the workspace's plan includes and how much is left: AI images and AI video clips (included, used, left) and the day the monthly numbers start again. Writing with AI is not limited; questions to the assistant are counted only on a free trial.
Use it whenever the user asks how many AI images, videos or questions they have left, or before making several images or clips at once.`,
      inputSchema: z.object({}),
      mcp: {
        annotations: {
          title: 'AI Allowance',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      outputSchema: z.object({
        plan: z.string().nullable(),
        trial: z.boolean(),
        images: counted,
        videoClips: counted,
        writing: z.literal('not limited'),
        assistantQuestions: z.union([counted, z.literal('not limited')]),
        startsAgainOn: z.string().nullable(),
        note: z.string(),
      }),
      execute: async (inputData, context) => {
        checkAuth(inputData, context);
        const org = JSON.parse(
          (context?.requestContext as any)?.get('organization') as string
        );
        return this._subscriptionService.aiAllowance(org);
      },
    });
  }
}
