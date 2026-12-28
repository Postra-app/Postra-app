import {
  AgentToolInterface,
} from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { Injectable } from '@nestjs/common';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import z from 'zod';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';
import { runChannels } from '@gitroom/nestjs-libraries/chat/agent-instructions';

@Injectable()
export class IntegrationListTool implements AgentToolInterface {
  constructor(private _integrationService: IntegrationService) {}
  name = 'integrationList';

  run() {
    return createTool({
      id: 'integrationList',
      description: `List the social channels (integrations) connected to this workspace: the id, name and platform of each. Call it first: posts are scheduled to a channel by its id. "count" is how many channels there are; "selected" (when present) marks the channels the user's message is about.`,
      inputSchema: z.object({}),
      mcp: {
        annotations: {
          title: 'List Integrations',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      outputSchema: z.object({
        output: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            picture: z.string(),
            platform: z.string(),
            // only when the app sent channels with the run: the ones the
            // message is about
            selected: z.boolean().optional(),
            // present and true only when posts to it would fail
            refreshNeeded: z
              .boolean()
              .optional()
              .describe(
                'The channel lost its connection: posts to it fail until the person reconnects it in Postra'
              ),
          })
        ),
        // how many channels the list holds: counted here, a model counting
        // 18 rows answered 19
        count: z.number(),
      }),
      execute: async (inputData, context) => {
        checkAuth(inputData, context);
        const organizationId = JSON.parse(
          (context?.requestContext as any)?.get('organization') as string
        ).id;

        // Only channels a post can go to: a disabled one publishes nothing,
        // and the output schema drops "disabled", so listed it looked usable.
        // A channel still being connected (no page picked yet) cannot publish
        // either; an assistant that scheduled to it got the platform's error.
        const chosen = new Set(
          runChannels(
            (context?.requestContext as any)?.get('integrations')
          ).map((channel) => channel.id)
        );
        const output = (
          await this._integrationService.getIntegrationsList(organizationId)
        )
          .filter(
            (p) =>
              !p.disabled &&
              !p.inBetweenSteps &&
              !this._integrationService.needsPageSelection(p)
          )
          .map((p) => ({
            name: p.customName || p.name,
            id: p.id,
            picture: p.picture || '/no-picture.jpg',
            platform: p.providerIdentifier,
            display: p.profile,
            type: p.type,
            ...(chosen.size ? { selected: chosen.has(p.id) } : {}),
            ...(p.refreshNeeded ? { refreshNeeded: true } : {}),
          }));

        return { output, count: output.length };
      },
    });
  }
}
