import {
  RunChannel,
  runChannels,
} from '@gitroom/nestjs-libraries/chat/agent-instructions';
import { aiUsageOrgContext } from '@gitroom/nestjs-libraries/services/ai-usage.model-wrap';
import { Throttle } from '@nestjs/throttler';
import {
  Logger,
  Controller,
  Get,
  HttpException,
  Post,
  Req,
  Res,
  Query,
  Param,
  Body,
  Put,
  NotFoundException,
} from '@nestjs/common';
import {
  CopilotRuntime,
  copilotRuntimeNodeHttpEndpoint,
} from '@copilotkit/runtime';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { Organization } from '@prisma/client';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { BrandKitService } from '@gitroom/nestjs-libraries/database/prisma/brand-kit/brand-kit.service';
import { MastraAgent } from '@ag-ui/mastra';
import { PostraAgentRunner } from '@gitroom/nestjs-libraries/chat/postra.agent.runner';
import { MastraService } from '@gitroom/nestjs-libraries/chat/mastra.service';
import {
  agentRouteRequest,
  isAgentGeneration,
  takeAgentRunSlot,
} from '@gitroom/nestjs-libraries/chat/agent-run-slot';
import { PendingActionService } from '@gitroom/nestjs-libraries/chat/pending-action.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { markFeatureRead } from '@gitroom/backend/metrics/feature-events.interceptor';
import { ThreadTitleDto } from '@gitroom/nestjs-libraries/dtos/copilot/thread-title.dto';
import { Request, Response } from 'express';
import { RequestContext } from '@mastra/core/di';
import { recordAgentMessage } from '@gitroom/nestjs-libraries/services/ai-usage.record';
import {
  agentLimitMessage,
  TRIAL_AUTOCOMPLETE_PER_DAY,
} from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { withinTrialDay } from '@gitroom/backend/services/auth/trial-ai-daily.guard';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import { AuthorizationActions, Sections } from '@gitroom/nestjs-libraries/services/auth/permission.exception.class';
import { OpenaiService } from '@gitroom/nestjs-libraries/openai/openai.service';
import { AutocompleteDto } from '@gitroom/nestjs-libraries/dtos/copilot/autocomplete.dto';

export type ChannelsContext = {
  integrations: RunChannel[];
  organization: string;
  ui: string;
  brandKit: string;
  ownPosts: string[];
};

// The runtime answers with its own CORS headers; without these it allows any
// origin. Same list as the app's CORS in main.ts.
const copilotCors = () => ({
  origin: [
    process.env.FRONTEND_URL,
    ...(process.env.NOT_SECURED ? ['http://localhost:6274'] : []),
    ...(process.env.MAIN_URL ? [process.env.MAIN_URL] : []),
  ].filter((o): o is string => !!o),
  credentials: !process.env.NOT_SECURED,
});

@Controller('/copilot')
export class CopilotController {
  constructor(
    private _subscriptionService: SubscriptionService,
    private _mastraService: MastraService,
    private _brandKitService: BrandKitService,
    private _pendingActionService: PendingActionService,
    private _postsService: PostsService,
    private _openaiService: OpenaiService
  ) {}
  // There is no /copilot/chat. It mounted CopilotKit's default agent on
  // gpt-4.1 with none of what /copilot/agent checks: no fair-use count, no
  // run slot, and the runtime's own thread store, which answers to anyone
  // holding a thread id. Nothing in the app called it.

  // Ghost text in the signature, AutoPost and Plugs editors. CopilotKit's
  // textarea stopped asking for suggestions itself (a stub since 1.60), so
  // the editors call this with their own suggestion function. Best effort: an
  // OpenAI failure is no suggestion, not an error in the editor.
  @Post('/autocomplete')
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  async autocomplete(
    @GetOrgFromRequest() organization: Organization,
    @Body() body: AutocompleteDto
  ) {
    // A trial's suggestions for the day are used: no suggestion, as when
    // OpenAI fails. A 402 here would open a dialog while the customer types.
    if (
      !(await withinTrialDay(
        organization,
        'autocomplete',
        TRIAL_AUTOCOMPLETE_PER_DAY
      ))
    ) {
      return { suggestion: '' };
    }
    try {
      return {
        suggestion: await this._openaiService.autocomplete(
          body.surface,
          body.before,
          body.after ?? '',
          organization.id
        ),
      };
    } catch (err) {
      Logger.warn(
        `Autocomplete failed: ${err instanceof Error ? err.message : String(err)}`,
        'CopilotController'
      );
      return { suggestion: '' };
    }
  }

  @Post('/agent')
  @Throttle({ default: { ttl: 300000, limit: 60 } })
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  async agent(
    @Req() req: Request,
    @Res() res: Response,
    @GetOrgFromRequest() organization: Organization
  ) {
    if (
      process.env.OPENAI_API_KEY === undefined ||
      process.env.OPENAI_API_KEY === ''
    ) {
      Logger.warn('OpenAI API key not set, chat functionality will not work');
      return;
    }

    // Only our methods, and a thread of this organisation (agent-run-slot.ts).
    const route = agentRouteRequest(req.body);
    if (!route.allowed) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const mastra = await this._mastraService.mastra();
    if (route.threadId) {
      const memory = await mastra.getAgent('postra').getMemory();
      const thread = await memory?.getThreadById({ threadId: route.threadId });
      if (thread && thread.resourceId !== organization.id) {
        res.status(404).json({ error: 'Thread not found' });
        return;
      }
    }

    // Monthly fair use (pricing.agent_messages, questions counted in
    // AiUsage). Like the image/video paths, only enforced with billing on —
    // without a publishable key the ledger is advisory. The chat UI checks the
    // same budget via GET /copilot/credits?type=ai_agent and shows a banner,
    // so this 402 is the backstop, not the primary UX.
    if (process.env.STRIPE_PUBLISHABLE_KEY) {
      const { credits } = await this._subscriptionService.checkCredits(
        organization,
        'ai_agent'
      );
      if (credits <= 0) {
        res.status(402).json({
          error: agentLimitMessage(organization.isTrailing),
        });
        return;
      }
    }

    // Only a reply costs tokens; the chat also asks which agents exist and
    // loads thread state on every page load.
    if (isAgentGeneration(req.body)) {
      const release = await takeAgentRunSlot(organization.id);
      if (!release) {
        res.status(429).json({
          error:
            'The AI assistant is already answering in another chat. Wait for it to finish, then try again.',
        });
        return;
      }
      res.on('close', () => {
        release().catch((): undefined => undefined);
      });
      recordAgentMessage(organization.id);
    } else {
      // Not a message: the page asking which agents exist or loading a
      // thread. Recorded only if it fails.
      markFeatureRead(req);
    }

    const requestContext = new RequestContext<ChannelsContext>();
    // The channels the app sent with the run (the web's `properties`, the
    // phone app's connected channels), reduced to ids and platforms: the
    // assistant's instructions read them (runChannelsRule).
    requestContext.set(
      'integrations',
      runChannels(req?.body?.body?.forwardedProps?.integrations)
    );

    requestContext.set('organization', JSON.stringify(organization));
    requestContext.set('ui', 'true');

    // Give the agent the org's Brand Kit (voice, colors, font) so it writes in
    // the user's brand and reflects it when generating images/designs.
    // Their own posts show how they write (writing-rules.ts).
    const [brandKit, ownPosts] = await Promise.all([
      this._brandKitService.getNormalized(organization.id),
      this._postsService.getOwnPosts(organization.id),
    ]);
    requestContext.set('brandKit', brandKit ? JSON.stringify(brandKit) : '');
    requestContext.set('ownPosts', ownPosts);

    const agents = MastraAgent.getLocalAgents({
      resourceId: organization.id,
      mastra,
      requestContext: requestContext as any,
    });
    // Opening a chat gets its history from Mastra's memory, not only from
    // runs this process remembers (postra.agent.runner.ts).
    const memory = await mastra.getAgent('postra').getMemory();
    const runner = new PostraAgentRunner(async (threadId) => {
      // A new chat has no thread until its first answer: no history.
      const thread = await memory?.getThreadById({ threadId });
      if (!memory || !thread || thread.resourceId !== organization.id) {
        return [];
      }
      return (
        await memory.recall({
          threadId,
          resourceId: organization.id,
          perPage: false,
        })
      ).messages;
    });
    const runtime = new CopilotRuntime({
      agents,
      runner,
    });

    // The agents answer every run; no service adapter, so no unmetered
    // default model behind them.
    const copilotRuntimeHandler = copilotRuntimeNodeHttpEndpoint({
      endpoint: '/copilot/agent',
      cors: copilotCors(),
      runtime,
    });

    // ALS scope so the metered agent model (built once at boot; agentModelId()
    // in chat/agent-budget.ts) can attribute its token usage to this request's
    // organization.
    return aiUsageOrgContext.run(organization.id, () =>
      copilotRuntimeHandler(req, res)
    );
  }

  /**
   * The other half of the destructive tools: they park the action and return a
   * token, and nothing happens until this runs. Approving is a person clicking
   * a card in the chat, so the model cannot reach it however it is prompted.
   */
  @Post('/pending/:token/approve')
  @Throttle({ default: { ttl: 300000, limit: 60 } })
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  async approvePendingAction(
    @GetOrgFromRequest() organization: Organization,
    @Param('token') token: string
  ) {
    const action = await this._pendingActionService.consume(
      token,
      organization.id
    );
    if (!action) {
      throw new HttpException(
        'This confirmation is no longer valid - it was already used or it expired. Ask the assistant again.',
        410
      );
    }

    if (action.kind === 'deletePost') {
      await this._postsService.deletePost(
        organization.id,
        action.payload.group
      );
      return { done: true, kind: action.kind };
    }

    // With the plan's allowance for the month the post moves to, as a move
    // in the calendar has.
    await this._postsService.changeDate(
      organization.id,
      action.payload.id,
      action.payload.date,
      'schedule',
      false,
      await this._subscriptionService.postCap(
        organization.id,
        organization.createdAt
      )
    );
    return { done: true, kind: action.kind };
  }

  @Post('/pending/:token/decline')
  @Throttle({ default: { ttl: 300000, limit: 60 } })
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  async declinePendingAction(
    @GetOrgFromRequest() organization: Organization,
    @Param('token') token: string
  ) {
    await this._pendingActionService.consume(token, organization.id);
    return { done: true, declined: true };
  }

  @Get('/credits')
  calculateCredits(
    @GetOrgFromRequest() organization: Organization,
    @Query('type') type: 'ai_images' | 'ai_videos' | 'ai_agent'
  ) {
    return this._subscriptionService.checkCredits(
      organization,
      type || 'ai_images'
    );
  }

  @Get('/:thread/list')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  async getMessagesList(
    @GetOrgFromRequest() organization: Organization,
    @Param('thread') threadId: string
  ): Promise<any> {
    const mastra = await this._mastraService.mastra();
    const memory = await mastra.getAgent('postra').getMemory();
    try {
      // Every message of the chat: recall pages by 10 by default, and the
      // chat showed only its first ten.
      return await memory.recall({
        resourceId: organization.id,
        threadId,
        perPage: false,
      });
    } catch (err) {
      Logger.warn(`Could not recall messages for thread ${threadId}: ${err}`);
      return { messages: [] };
    }
  }

  // Renames a chat. Only a thread of this organisation: another
  // organisation's id answers 404, as if it did not exist. The thread's
  // metadata is passed back unchanged so a rename touches the title alone.
  @Put('/:thread/title')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  async renameThread(
    @GetOrgFromRequest() organization: Organization,
    @Param('thread') threadId: string,
    @Body() body: ThreadTitleDto
  ) {
    const mastra = await this._mastraService.mastra();
    const memory = await mastra.getAgent('postra').getMemory();
    const thread = await memory?.getThreadById({ threadId });
    if (!memory || !thread || thread.resourceId !== organization.id) {
      throw new NotFoundException('Chat not found');
    }
    const updated = await memory.updateThread({
      id: threadId,
      title: body.title,
      metadata: thread.metadata ?? {},
    });
    return { id: updated.id, title: updated.title };
  }

  @Get('/list')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  async getList(@GetOrgFromRequest() organization: Organization) {
    const mastra = await this._mastraService.mastra();
    const memory = await mastra.getAgent('postra').getMemory();
    const list = await memory.listThreads({
      filter: { resourceId: organization.id },
      perPage: 100000,
      page: 0,
      orderBy: { field: 'createdAt', direction: 'DESC' },
    });

    return {
      threads: list.threads.map((p) => ({
        id: p.id,
        title: p.title,
        // A chat is titled after its first answer; until then the list
        // names it by when it started.
        createdAt: p.createdAt,
      })),
    };
  }
}
