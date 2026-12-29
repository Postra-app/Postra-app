import { PostReviewService } from '@gitroom/nestjs-libraries/database/prisma/post-reviews/post-review.service';
import {
  CreatePostReviewDto,
  UpdatePostReviewDto,
} from '@gitroom/nestjs-libraries/dtos/posts/post-review.dto';
import { Throttle } from '@nestjs/throttler';
import { WorksWithoutRequestCounter } from '@gitroom/nestjs-libraries/throttler/throttler.provider';
import { withIdempotencyKey } from '@gitroom/backend/services/posts/idempotency';
import { AccountAgeGuard } from '@gitroom/backend/services/auth/account-age.guard';
import { TrialAiDailyGuard } from '@gitroom/backend/services/auth/trial-ai-daily.guard';
import {
  Body,
  Headers,
  Controller,
  Delete,
  Get,
  HttpException,
  Param,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
  Logger,
} from '@nestjs/common';
import { isAiOutage } from '@gitroom/nestjs-libraries/openai/ai-outage';
import { AI_UNAVAILABLE } from '@gitroom/backend/api/routes/ai.unavailable.exception';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { Organization, User } from '@prisma/client';
import { PermissionsService } from '@gitroom/backend/services/auth/permissions/permissions.service';
import { saveTypeOfPost } from '@gitroom/nestjs-libraries/dtos/posts/create.post.dto';
import { GetPostsDto } from '@gitroom/nestjs-libraries/dtos/posts/get.posts.dto';
import { GetPostsListDto } from '@gitroom/nestjs-libraries/dtos/posts/get.posts.list.dto';
import { SearchPostsDto } from '@gitroom/nestjs-libraries/dtos/posts/search.posts.dto';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import { ApiTags } from '@nestjs/swagger';
import { GeneratorDto } from '@gitroom/nestjs-libraries/dtos/generator/generator.dto';
import { CreateGeneratedPostsDto } from '@gitroom/nestjs-libraries/dtos/generator/create.generated.posts.dto';
import { SeparatePostsDto } from '@gitroom/nestjs-libraries/dtos/posts/separate.posts.dto';
import { AgentGraphService } from '@gitroom/nestjs-libraries/agent/agent.graph.service';
import { Response } from 'express';
import { GetUserFromRequest } from '@gitroom/nestjs-libraries/user/user.from.request';
import { ShortLinkService } from '@gitroom/nestjs-libraries/short-linking/short.link.service';
import { CreateTagDto } from '@gitroom/nestjs-libraries/dtos/posts/create.tag.dto';
import { CreateCommentDto } from '@gitroom/nestjs-libraries/dtos/posts/create.comment.dto';
import {
  AuthorizationActions,
  Sections,
} from '@gitroom/nestjs-libraries/services/auth/permission.exception.class';
import { PostValidationException } from '@gitroom/backend/api/routes/posts.validation.exception';

@ApiTags('Posts')
@Controller('/posts')
export class PostsController {
  constructor(
    private _postsService: PostsService,
    private _agentGraphService: AgentGraphService,
    private _shortLinkService: ShortLinkService,
    private _permissionsService: PermissionsService,
    private _postReviewService: PostReviewService
  ) {}

  @Get('/:id/statistics')
  @Throttle({ default: { ttl: 300_000, limit: 60 } })
  async getStatistics(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._postsService.getStatistics(org.id, id);
  }

  @Get('/:id/missing')
  @Throttle({ default: { ttl: 300_000, limit: 30 } })
  async getMissingContent(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._postsService.getMissingContent(org.id, id);
  }

  @Put('/:id/release-id')
  async updateReleaseId(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body('releaseId') releaseId: string
  ) {
    return this._postsService.updateReleaseId(org.id, id, releaseId);
  }

  @Post('/should-shortlink')
  async shouldShortlink(@Body() body: { messages: string[] }) {
    return { ask: this._shortLinkService.askShortLinkedin(body.messages) };
  }

  // The shared preview asks before it shows the comment form: only the
  // organisation that made the post can comment, and someone else who opened
  // the link got the form and then "The comment was not sent".
  @Get('/:id/can-comment')
  async canComment(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return { canComment: await this._postsService.isOrganisationPost(org.id, id) };
  }

  @Post('/:id/comments')
  @Throttle({ default: { ttl: 300_000, limit: 30 } })
  async createComment(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('id') id: string,
    @Body() body: CreateCommentDto
  ) {
    return this._postsService.createComment(org.id, user.id, id, body.comment);
  }

  // "Ask for approval": a link for the author's client, who answers without
  // an account (PublicController /public/reviews). The key is in the answer
  // once; a new link turns the earlier ones of the post off.
  @Post('/:id/reviews')
  @Throttle({ default: { ttl: 300_000, limit: 30 } })
  createReview(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('id') id: string,
    @Body() body: CreatePostReviewDto
  ) {
    return this._postReviewService.create(
      org.id,
      user.id,
      id,
      body.scheduleOnApproval
    );
  }

  // The client's latest answer, for the author.
  @Get('/:id/reviews')
  latestReview(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._postReviewService.latest(org.id, id);
  }

  @Put('/:id/reviews/:reviewId')
  @Throttle({ default: { ttl: 300_000, limit: 60 } })
  updateReview(
    @GetOrgFromRequest() org: Organization,
    @Param('reviewId') reviewId: string,
    @Body() body: UpdatePostReviewDto
  ) {
    return this._postReviewService.setScheduleOnApproval(
      org.id,
      reviewId,
      body.scheduleOnApproval
    );
  }

  @Delete('/:id/reviews/:reviewId')
  @Throttle({ default: { ttl: 300_000, limit: 60 } })
  revokeReview(
    @GetOrgFromRequest() org: Organization,
    @Param('reviewId') reviewId: string
  ) {
    return this._postReviewService.revoke(org.id, reviewId);
  }

  @Get('/tags')
  async getTags(@GetOrgFromRequest() org: Organization) {
    return { tags: await this._postsService.getTags(org.id) };
  }

  @Post('/tags')
  async createTag(
    @GetOrgFromRequest() org: Organization,
    @Body() body: CreateTagDto
  ) {
    return this._postsService.createTag(org.id, body);
  }

  @Put('/tags/:id')
  async editTag(
    @GetOrgFromRequest() org: Organization,
    @Body() body: CreateTagDto,
    @Param('id') id: string
  ) {
    return this._postsService.editTag(id, org.id, body);
  }

  @Delete('/tags/:id')
  async deleteTag(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    return this._postsService.deleteTag(id, org.id);
  }

  @Get('/')
  async getPosts(
    @GetOrgFromRequest() org: Organization,
    @Query() query: GetPostsDto
  ) {
    return this._postsService.getPostsMinified(org.id, query);
  }

  // Which posts wait for a client's answer and what the clients said, for the
  // signs in the calendar, the editor and the phone app.
  @Get('/reviews')
  upcomingReviews(@GetOrgFromRequest() org: Organization) {
    return this._postReviewService.upcoming(org.id);
  }

  @Get('/find-slot')
  async findSlot(@GetOrgFromRequest() org: Organization) {
    return { date: await this._postsService.findFreeDateTime(org.id) };
  }

  @Get('/find-slot/:id')
  async findSlotIntegration(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id?: string
  ) {
    return { date: await this._postsService.findFreeDateTime(org.id, id) };
  }

  @Get('/list')
  async getPostsList(
    @GetOrgFromRequest() org: Organization,
    @Query() query: GetPostsListDto
  ) {
    return this._postsService.getPostsList(org.id, query);
  }

  // A slow typist sends a request per letter, so the limit leaves room for that.
  @Get('/search')
  @Throttle({ default: { ttl: 60_000, limit: 120 } })
  async searchPosts(
    @GetOrgFromRequest() org: Organization,
    @Query() query: SearchPostsDto
  ) {
    return this._postsService.searchPosts(org.id, query);
  }

  // How many posts with a link a Facebook Page already has in the month of
  // `date`, for the composer's note about Facebook's limit. A number only.
  @Get('/facebook-links')
  facebookLinks(
    @GetOrgFromRequest() org: Organization,
    @Query('integration') integration: string,
    @Query('date') date: string,
    @Query('group') group?: string
  ) {
    return this._postsService.countFacebookLinks(
      org.id,
      String(integration || ''),
      String(date || ''),
      group ? String(group) : undefined
    );
  }

  @Get('/old')
  oldPosts(
    @GetOrgFromRequest() org: Organization,
    @Query('date') date: string
  ) {
    return this._postsService.getOldPosts(org.id, date);
  }

  @Get('/group/:group/debug-export')
  async getPostGroupDebugExport(
    @GetOrgFromRequest() org: Organization,
    @GetUserFromRequest() user: User,
    @Param('group') group: string
  ) {
    if (!user.isSuperAdmin) {
      throw new HttpException('Forbidden', 403);
    }
    return this._postsService.getPostGroupDebugExport(org.id, group);
  }

  @Get('/group/:group')
  getPostsByGroup(@GetOrgFromRequest() org: Organization, @Param('group') group: string) {
    return this._postsService.getPostsByGroup(org.id, group);
  }

  @Get('/:id')
  getPost(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._postsService.getPost(org.id, id);
  }

  @Post('/valid')
  @WorksWithoutRequestCounter()
  @Throttle({ default: { ttl: 300_000, limit: 120 } })
  async validatePosts(
    @GetOrgFromRequest() org: Organization,
    @Body() rawBody: any
  ) {
    return this._postsService.validatePosts(org.id, rawBody?.posts || []);
  }

  @Post('/')
  @WorksWithoutRequestCounter()
  @CheckPolicies([AuthorizationActions.Create, Sections.POSTS_PER_MONTH])
  @Throttle({ default: { ttl: 300_000, limit: 120 } })
  async createPost(
    @GetOrgFromRequest() org: Organization,
    @Body() rawBody: any,
    // The native app sends `x-client: mobile`; without reading it here every
    // post from a phone was filed as WEB and the two were indistinguishable.
    @Headers('x-client') client?: string,
    @Headers('idempotency-key') idempotencyKey?: string
  ) {
    return withIdempotencyKey('posts', org.id, idempotencyKey, rawBody, () =>
      this.createPostOnce(org, rawBody, client)
    );
  }

  private async createPostOnce(
    org: Organization,
    rawBody: any,
    client?: string
  ) {
    // Server-side validation — never trust the client to have validated.
    const validation = await this._postsService.validatePosts(
      org.id,
      rawBody?.posts || []
    );

    const fail = (item: (typeof validation)[number], error: string) => {
      throw new PostValidationException({
        provider: item.identifier,
        name: item.name,
        error,
      });
    };

    for (const item of validation) {
      if (item.emptyContent) {
        fail(
          item,
          'Your post should have at least one character or one image.'
        );
      }
      if (item.tooManyMedia) {
        fail(item, item.errors as string);
      }
    }

    // A channel kept as a draft gets these checks once it's scheduled.
    for (const [index, item] of validation.entries()) {
      if (saveTypeOfPost(rawBody, rawBody?.posts?.[index]) !== 'draft') {
        if (!item.valid) {
          fail(item, item.settingsError || 'Please fix your settings');
        }
        if (item.errors !== true) {
          fail(item, item.errors as string);
        }
        if (item.tooLong) {
          fail(item, 'post is too long, please fix it');
        }
      }
    }

    const body = await this._postsService.mapTypeToPost(rawBody, org.id);
    return this._postsService.createPost(
      org.id,
      body,
      client === 'mobile' ? 'MOBILE' : 'WEB',
      await this._permissionsService.postCap(
        org.id,
        org.createdAt,
        org.isTrailing
      )
    );
  }

  @Post('/generator/draft')
  @Throttle({ default: { ttl: 300000, limit: 20 } })
  @CheckPolicies([AuthorizationActions.Create, Sections.POSTS_PER_MONTH])
  generatePostsDraft(
    @GetOrgFromRequest() org: Organization,
    @Body() body: CreateGeneratedPostsDto
  ) {
    return this._postsService.generatePostsDraft(org.id, body);
  }

  @Post('/generator')
  @Throttle({ default: { ttl: 300000, limit: 10 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  @CheckPolicies(
    [AuthorizationActions.Create, Sections.POSTS_PER_MONTH],
    [AuthorizationActions.Create, Sections.AI]
  )
  async generatePosts(
    @GetOrgFromRequest() org: Organization,
    @Body() body: GeneratorDto,
    @Res({ passthrough: false }) res: Response
  ) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try {
      for await (const line of this._agentGraphService.run(org.id, body)) {
        res.write(JSON.stringify(line) + '\n');
      }
    } catch (err) {
      // Nothing sent yet: the usual filters answer (503 when AI is down).
      if (!res.headersSent) {
        throw err;
      }
      // Mid-stream the status is already 201; say it in the stream, or the
      // modal only sees a response that stopped.
      Logger.error(
        `Post generator failed mid-stream: ${(err as Error)?.message}`,
        'PostsController'
      );
      res.write(
        JSON.stringify({
          name: 'error',
          message: isAiOutage(err) ? AI_UNAVAILABLE : '',
        }) + '\n'
      );
    }

    res.end();
  }

  @Delete('/:group')
  @WorksWithoutRequestCounter()
  @Throttle({ default: { ttl: 300_000, limit: 120 } })
  deletePost(
    @GetOrgFromRequest() org: Organization,
    @Param('group') group: string
  ) {
    return this._postsService.deletePost(org.id, group);
  }

  @Put('/:id/date')
  @WorksWithoutRequestCounter()
  @Throttle({ default: { ttl: 300_000, limit: 120 } })
  async changeDate(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body('date') date: string,
    // 'update' when no action is sent: a client that leaves it out must never
    // put a post back in the queue (and so publish it again).
    @Body('action') action: 'schedule' | 'update' = 'update',
    @Body('republish') republish?: boolean
  ) {
    // The month it moves to is checked in changeDate, with the move.
    return this._postsService.changeDate(
      org.id,
      id,
      date,
      action,
      republish === true,
      await this._permissionsService.postCap(
        org.id,
        org.createdAt,
        org.isTrailing
      )
    );
  }

  // Splits a long post into a thread with OpenAI: a plan with AI, like every
  // other AI route (without it an organisation with no plan spent
  // our key).
  @Post('/separate-posts')
  @Throttle({ default: { ttl: 300000, limit: 20 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  async separatePosts(
    @GetOrgFromRequest() org: Organization,
    @Body() body: SeparatePostsDto
  ) {
    return this._postsService.separatePosts(body.content, body.len, org.id);
  }
}
