import { AgentToolInterface } from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';
import { currentMarket } from '@gitroom/helpers/market/market';
import {
  PL_OCCASIONS_YEAR,
  plOccasionsBetween,
} from '@gitroom/helpers/occasions/pl.occasions';
import {
  UK_OCCASIONS_YEAR,
  ukOccasionsBetween,
} from '@gitroom/helpers/occasions/uk.occasions';

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('A day, YYYY-MM-DD');

// "What is coming up that I could post about?" The assistant answered from
// memory, and a remembered date for Mother's Day or Diwali can be a year out.
// The country is the market's (MARKET). Read-only: the same list Studio shows under Upcoming occasions.
@Injectable()
export class ListOccasionsTool implements AgentToolInterface {
  name = 'listOccasions';

  run() {
    const poland = currentMarket().code === 'pl';
    const country: 'PL' | 'UK' = poland ? 'PL' : 'UK';
    const place = poland ? 'Poland' : 'the UK';
    const year = poland ? PL_OCCASIONS_YEAR : UK_OCCASIONS_YEAR;
    return createTool({
      id: 'listOccasions',
      description: `Lists the ${poland ? 'days in Poland' : 'UK days'} worth a social media post between two dates in ${year}: bank holidays, national days, big events and awareness weeks, each with its exact date and one post idea. An occasion that lasts several days is listed when any of its days falls between the dates; "expected" marks a date that depends on the moon.
Use it whenever the user plans posts around holidays, events or seasons in ${place}, or asks what is coming up.`,
      inputSchema: z.object({ from: day, to: day }),
      mcp: {
        annotations: {
          title: poland ? 'List Occasions in Poland' : 'List UK Occasions',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      outputSchema: z.object({
        country: z.literal(country),
        yearCovered: z.number(),
        occasions: z.array(
          z.object({
            date: z.string(),
            to: z.string().optional(),
            name: z.string(),
            where: z.string().optional(),
            bankHoliday: z.boolean().optional(),
            expected: z.boolean().optional(),
            idea: z.string(),
          })
        ),
      }),
      execute: async (inputData, context) => {
        checkAuth(inputData, context);
        return {
          country,
          yearCovered: year,
          occasions: (poland ? plOccasionsBetween : ukOccasionsBetween)(
            inputData.from,
            inputData.to
          ),
        };
      },
    });
  }
}
