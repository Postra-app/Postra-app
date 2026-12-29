import { countFacebookLinks } from '@gitroom/helpers/utils/facebook.links';
import { postsCycleWindow } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';
import { resolve, sep } from 'node:path';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import {
  PostsRepository,
  PostVersion,
} from '@gitroom/nestjs-libraries/database/prisma/posts/posts.repository';
import {
  CreatePostDto,
  saveTypeOfPost,
  MAX_POSTS_PER_REQUEST,
} from '@gitroom/nestjs-libraries/dtos/posts/create.post.dto';
import dayjs from 'dayjs';
import { registerPostsOverdueGauge } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.overdue.metric';
import {
  isPublishQueue,
  publishQueueOf,
} from '@gitroom/nestjs-libraries/temporal/publish.queue';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import {
  Integration,
  Post,
  Media,
  From,
  CreationMethod,
  Prisma,
  State,
} from '@prisma/client';
import {
  CountedPost,
  PostCap,
  isPostDate,
  postsCountedBy,
  postsReleasedBy,
} from '@gitroom/nestjs-libraries/database/prisma/posts/post.cap';
import {
  AuthorizationActions,
  Sections,
  SubscriptionException,
} from '@gitroom/nestjs-libraries/services/auth/permission.exception.class';
import { GetPostsDto } from '@gitroom/nestjs-libraries/dtos/posts/get.posts.dto';
import { GetPostsListDto } from '@gitroom/nestjs-libraries/dtos/posts/get.posts.list.dto';
import { SearchPostsDto } from '@gitroom/nestjs-libraries/dtos/posts/search.posts.dto';
import { groupBy, shuffle, uniqBy } from 'lodash';
import {
  PostingTime,
  postingTimeOn,
} from '@gitroom/helpers/utils/posting.times';
import { randomUUID as uuidv4 } from 'crypto';
import { CreateGeneratedPostsDto } from '@gitroom/nestjs-libraries/dtos/generator/create.generated.posts.dto';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { redactSecretsInJson } from '@gitroom/nestjs-libraries/services/redact.secrets';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import utc from 'dayjs/plugin/utc';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { ShortLinkService } from '@gitroom/nestjs-libraries/short-linking/short.link.service';
import { CreateTagDto } from '@gitroom/nestjs-libraries/dtos/posts/create.tag.dto';
import {
  minifyPostsList,
  minifyPosts,
} from '@gitroom/helpers/utils/posts.list.minify';
import { fetchMediaBuffer } from '@gitroom/nestjs-libraries/media/fetch.media.buffer';
import { readFile } from 'node:fs/promises';
import {
  isPostImage,
  needsConversion,
  toFittingImage,
  type PostImageFormat,
  type PostImageLimit,
} from '@gitroom/nestjs-libraries/upload/postable.image';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { Readable } from 'stream';
import { OpenaiService } from '@gitroom/nestjs-libraries/openai/openai.service';
dayjs.extend(utc);
import * as Sentry from '@sentry/nestjs';
import { TemporalService } from 'nestjs-temporal-core';
import { TypedSearchAttributes } from '@temporalio/common';
import {
  organizationId,
  postId as postIdSearchParam,
} from '@gitroom/nestjs-libraries/temporal/temporal.search.attribute';
import {
  AnalyticsData,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { timer } from '@gitroom/helpers/utils/timer';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { readablePostError } from '@gitroom/nestjs-libraries/database/prisma/posts/post.error.message';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { stripLinks } from '@gitroom/helpers/utils/strip.links';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import { providerTextLength } from '@gitroom/helpers/utils/count.length';
import { refusalCode } from '@gitroom/nestjs-libraries/database/prisma/posts/refusal.code';
import {
  instagramOverLimit,
  TRIAL_REEL_REFUSED,
} from '@gitroom/nestjs-libraries/integrations/social/instagram.provider';

type PostWithConditionals = Post & {
  integration?: Integration;
  childrenPost: Post[];
};

const postCapException = () =>
  new SubscriptionException({
    section: Sections.POSTS_PER_MONTH,
    action: AuthorizationActions.Create,
  });

// As in CreatePostDto (ArrayMaxSize).
// A publish run that could not be started (Temporal restarting, a network
// blip) is tried again after these waits: soon, then every 30 s, for about
// ten minutes in all. Without it only the hourly sweep for missed posts
// picked such a post up, so a post saved during a five-minute outage went out
// 30 minutes late. Even steps, not growing ones: with 5, 15, 30, 60, 120 and
// 240 s the same post waited four minutes after Temporal was back.
export const START_RETRY_WAITS_MS = [
  5_000,
  15_000,
  ...Array.from({ length: 19 }, () => 30_000),
];
export const MAX_ITEMS_PER_POST = 100;
export const MAX_MEDIA_PER_ITEM = 20;
// What a request may name at all. Between this and MAX_MEDIA_PER_ITEM a post
// is answered per channel (Instagram says how many to remove) without
// running the channel's check on the files.
export const MAX_MEDIA_IN_BODY = 100;

// What the media library gives its rows (Prisma's uuid()).
const LIBRARY_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

@Injectable()
export class PostsService {
  private readonly _logger = new Logger(PostsService.name);
  private storage = UploadFactory.createStorage();
  // Posts whose publish run is still to be started, by post id.
  private readonly _startRetries = new Map<string, NodeJS.Timeout>();
  constructor(
    private _postRepository: PostsRepository,
    private _integrationManager: IntegrationManager,
    private _integrationService: IntegrationService,
    private _mediaService: MediaService,
    private _shortLinkService: ShortLinkService,
    private _openaiService: OpenaiService,
    private _temporalService: TemporalService,
    private _refreshIntegrationService: RefreshIntegrationService
  ) {
    registerPostsOverdueGauge((before) =>
      this._postRepository.countOverdue(before)
    );
  }

  getCurrentState(id: string) {
    return this._postRepository.getCurrentState(id);
  }

  organizationsWithPostsDueSoon(hours: number) {
    return this._postRepository.organizationsWithPostsDueSoon(hours);
  }

  searchForMissingThreeHoursPosts() {
    return this._postRepository.searchForMissingThreeHoursPosts();
  }

  updatePost(id: string, postId: string, releaseURL: string, orgId?: string) {
    return this._postRepository.updatePost(id, postId, releaseURL, orgId);
  }

  clearReleases(orgId: string, ids: string[]) {
    return this._postRepository.clearReleases(orgId, ids);
  }

  async getMissingContent(
    orgId: string,
    postId: string,
    forceRefresh = false
  ): Promise<{ id: string; url: string }[]> {
    const post = await this._postRepository.getPostById(postId, orgId);
    if (!post || post.releaseId !== 'missing') {
      return [];
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      post.integration.providerIdentifier
    );

    if (!integrationProvider.missing) {
      return [];
    }

    const getIntegration = post.integration!;

    // A deleted channel is neither refreshed nor called: a refresh that
    // succeeded wrote its tokens back to the removed channel.
    if (getIntegration.deletedAt) {
      return [];
    }
    getIntegration.token = AuthService.decryptIntegrationToken(
      getIntegration.token
    );
    if (getIntegration.refreshToken) {
      getIntegration.refreshToken = AuthService.decryptIntegrationToken(
        getIntegration.refreshToken
      );
    }

    if (
      (dayjs(getIntegration?.tokenExpiration).isBefore(dayjs()) &&
        !integrationProvider.noRefreshBeforeCall) ||
      forceRefresh
    ) {
      const data = await this._refreshIntegrationService.refreshForRead(
        getIntegration
      );
      if (!data) {
        return [];
      }

      const { accessToken } = data;

      if (accessToken) {
        getIntegration.token = accessToken;

        if (integrationProvider.refreshWait) {
          await timer(10000);
        }
      } else {
        await this._integrationService.disconnectChannel(orgId, getIntegration);
        return [];
      }
    }

    try {
      return await integrationProvider.missing(
        getIntegration.internalId,
        getIntegration.token
      );
    } catch (e) {
      this._logger.warn(
        `getMissingContent failed: ${(e as Error)?.message ?? e}`
      );
      // Retry once after a token refresh; a second RefreshToken means the
      // refresh didn't help (revoked scope) — recursing again would loop,
      // refreshing the token on every turn.
      if (e instanceof RefreshToken && !forceRefresh) {
        return this.getMissingContent(orgId, postId, true);
      }
    }

    return [];
  }

  async getPostById(postId: string, orgId: string) {
    return this._postRepository.getPostById(postId, orgId);
  }

  async updateReleaseId(orgId: string, postId: string, releaseId: string) {
    if (typeof releaseId !== 'string' && typeof releaseId !== 'number') {
      throw new BadRequestException('releaseId is required');
    }
    const value = String(releaseId).trim();
    if (!value || value === 'missing' || value.length > 200) {
      throw new BadRequestException('Invalid releaseId');
    }
    const updated = await this._postRepository.updateReleaseId(
      postId,
      orgId,
      value
    );
    if (!updated) {
      throw new NotFoundException('No post waiting for a release id');
    }
    return updated;
  }

  // Whether the post's platform gives apps statistics of a post at all
  // (Telegram, Discord and a few others do not).
  updateResolvedRelease(
    id: string,
    orgId: string,
    releaseId: string,
    releaseURL: string
  ) {
    return this._postRepository.updateResolvedRelease(
      id,
      orgId,
      releaseId,
      releaseURL
    );
  }

  async postAnalyticsOffered(orgId: string, postId: string) {
    const post = await this._postRepository.getPostById(postId, orgId);
    if (!post?.integration) {
      return true;
    }
    return !!this._integrationManager.getSocialIntegration(
      post.integration.providerIdentifier
    )?.postAnalytics;
  }

  async checkPostAnalytics(
    orgId: string,
    postId: string,
    date: number,
    forceRefresh = false
  ): Promise<AnalyticsData[] | { missing: true }> {
    // Days to load, as in IntegrationService.checkAnalytics: the public API
    // passes `+date`, so a missing `date` asked the platform for NaN days.
    date = date > 0 ? date : 7;
    const post = await this._postRepository.getPostById(postId, orgId);
    if (!post || !post.releaseId) {
      return [];
    }

    if (post.releaseId === 'missing') {
      return { missing: true };
    }

    const integrationProvider = this._integrationManager.getSocialIntegration(
      post.integration.providerIdentifier
    );

    if (!integrationProvider.postAnalytics) {
      return [];
    }

    const getIntegration = post.integration!;

    // A deleted channel is neither refreshed nor called: a refresh that
    // succeeded wrote its tokens back to the removed channel.
    if (getIntegration.deletedAt) {
      return [];
    }
    getIntegration.token = AuthService.decryptIntegrationToken(
      getIntegration.token
    );
    if (getIntegration.refreshToken) {
      getIntegration.refreshToken = AuthService.decryptIntegrationToken(
        getIntegration.refreshToken
      );
    }

    if (
      (dayjs(getIntegration?.tokenExpiration).isBefore(dayjs()) &&
        !integrationProvider.noRefreshBeforeCall) ||
      forceRefresh
    ) {
      const data = await this._refreshIntegrationService.refreshForRead(
        getIntegration
      );
      if (!data) {
        return [];
      }

      const { accessToken } = data;

      if (accessToken) {
        getIntegration.token = accessToken;

        if (integrationProvider.refreshWait) {
          await timer(10000);
        }
      } else {
        await this._integrationService.disconnectChannel(orgId, getIntegration);
        return [];
      }
    }

    // Statistics are loaded live, except on a platform with a small daily
    // API budget, where an open of the same post's statistics within the
    // cache window reads the stored answer instead of spending the budget.
    if (integrationProvider.analyticsCacheSeconds) {
      const cached = await ioRedis.get(
        `integration:${orgId}:${post.id}:${date}`
      );
      if (cached) {
        return JSON.parse(cached);
      }
    }

    try {
      let releaseId = post.releaseId;
      let releaseURL = post.releaseURL || undefined;
      const resolved = await integrationProvider.resolveReleaseId?.(
        getIntegration.token,
        releaseId,
        getIntegration
      );
      if (resolved && resolved.postId !== releaseId) {
        await this._postRepository.updateResolvedRelease(
          post.id,
          orgId,
          resolved.postId,
          resolved.releaseURL
        );
        releaseId = resolved.postId;
        releaseURL = resolved.releaseURL;
      }

      const loadAnalytics = await integrationProvider.postAnalytics(
        getIntegration.internalId,
        getIntegration.token,
        releaseId,
        date,
        releaseURL
      );
      // An empty answer is not kept: a post minutes old has no numbers yet,
      // and kept for hours it would go on saying so after they arrive.
      if (!integrationProvider.analyticsCacheSeconds || loadAnalytics?.length) {
        await ioRedis.set(
          `integration:${orgId}:${post.id}:${date}`,
          JSON.stringify(loadAnalytics),
          'EX',
          !process.env.NODE_ENV || process.env.NODE_ENV === 'development'
            ? 1
            : integrationProvider.analyticsCacheSeconds ?? 3600
        );
      }
      return loadAnalytics;
    } catch (e) {
      this._logger.warn(
        `checkPostAnalytics failed: ${(e as Error)?.message ?? e}`
      );
      // Retry once, as in getMissingContent.
      if (e instanceof RefreshToken && !forceRefresh) {
        return this.checkPostAnalytics(orgId, postId, date, true);
      }
    }

    return [];
  }

  async getStatistics(orgId: string, id: string) {
    const getPost = await this.getPostsRecursively(id, true, orgId, true);
    const content = getPost.map((p) => p.content);
    const shortLinksTracking = await this._shortLinkService.getStatistics(
      content
    );

    return {
      clicks: shortLinksTracking,
    };
  }

  async mapTypeToPost(
    body: CreatePostDto,
    organization: string,
    replaceDraft: boolean = false
  ): Promise<CreatePostDto> {
    // `posts: {}` has no `.every` and was a 500 before validation.
    if (
      !Array.isArray(body?.posts) ||
      !body.posts.every((p) => p?.integration?.id)
    ) {
      throw new BadRequestException('All posts must have an integration id');
    }

    const integrationsById = new Map(
      (
        await this._integrationService.getIntegrationsByIds(organization, [
          ...new Set(body.posts.map((post) => post.integration.id)),
        ])
      ).map((integration) => [integration.id, integration])
    );

    const mappedValues = {
      ...body,
      type: replaceDraft ? 'schedule' : body.type,
      posts: body.posts.map((post) => {
        const integration = integrationsById.get(post.integration.id);

        if (!integration) {
          throw new BadRequestException(
            `Integration with id ${post.integration.id} not found`
          );
        }

        return {
          type: replaceDraft ? 'schedule' : body.type,
          ...post,
          settings: {
            ...(post.settings || ({} as any)),
            __type: integration.providerIdentifier,
          },
        };
      }),
    };

    const validationPipe = new ValidationPipe({
      skipMissingProperties: false,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    });

    return await validationPipe.transform(mappedValues, {
      type: 'body',
      metatype: CreatePostDto,
    });
  }

  async getPostsRecursively(
    id: string,
    includeIntegration = false,
    orgId?: string,
    isFirst?: boolean
  ): Promise<PostWithConditionals[]> {
    const post = await this._postRepository.getPost(
      id,
      includeIntegration,
      orgId,
      isFirst
    );

    if (!post) {
      return [];
    }

    if (!post.childrenPost?.length) {
      return [post];
    }

    // Fetch the rest of the thread with one query and follow parentPostId in
    // memory (previously one query per thread part).
    const chain = await this._postRepository.getPostsChain(post.group, orgId);
    const byParent = new Map(chain.map((p) => [p.parentPostId, p] as const));
    const result: PostWithConditionals[] = [post];
    let next = byParent.get(post.id);
    while (next) {
      result.push(next as PostWithConditionals);
      next = byParent.get(next.id);
    }
    return result;
  }

  async getPosts(orgId: string, query: GetPostsDto) {
    return this._postRepository.getPosts(orgId, query);
  }

  async getPostsMinified(orgId: string, query: GetPostsDto) {
    return minifyPosts({
      posts: await this._postRepository.getPosts(orgId, query),
    });
  }

  async getPostsList(orgId: string, query: GetPostsListDto) {
    return minifyPostsList(
      await this._postRepository.getPostsList(orgId, query)
    );
  }

  // Not minified: one page of twenty posts, asked for by hand.
  searchPosts(orgId: string, query: SearchPostsDto) {
    return this._postRepository.searchPosts(orgId, query);
  }

  async updateMedia(
    orgId: string,
    id: string,
    imagesList: any[],
    acceptedImages?: PostImageFormat[],
    maxImageSize?: PostImageLimit
  ) {
    try {
      let imageUpdateNeeded = false;
      const getImageList = await Promise.all(
        (
          await Promise.all(
            (imagesList || []).map(async (p: any) => {
              if (!p.path && p.id) {
                imageUpdateNeeded = true;
                // Org-scoped: a post's stored image list is client-controlled,
                // so a foreign media id must never resolve to another org's
                // asset/URL.
                return this._mediaService.getMediaByIdOrg(orgId, p.id);
              }

              // Posts saved before the flag existed (and any client that
              // stores only the path) carry no origin and may carry a made-up id.
              // The library row has both.
              if (p.id && p.aiGenerated === undefined) {
                const row =
                  (await this._mediaService.getMediaByIdOrg(orgId, p.id)) ||
                  (await this._mediaService.getMediaByPathOrg(orgId, p.path));
                return {
                  ...p,
                  // The assistant's posts were saved with made-up ids: the
                  // editor needs the library's own to open the design.
                  ...(row && !row.deletedAt ? { id: row.id } : {}),
                  aiGenerated: !!row?.aiGenerated,
                };
              }

              return p;
            })
          )
        )
          .filter((m: any) => m && m.path && this.isAllowedMediaPath(m.path))
          .map((m) => {
            return {
              ...m,
              url:
                m.path.indexOf('http') === -1
                  ? process.env.FRONTEND_URL +
                    '/' +
                    process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY +
                    m.path
                  : m.path,
              type: 'image',
              path:
                m.path.indexOf('http') === -1
                  ? process.env.UPLOAD_DIRECTORY + m.path
                  : m.path,
            };
          })
          .map(async (m) => {
            const adapted =
              acceptedImages &&
              (await this.adaptImage(m, acceptedImages, maxImageSize));
            if (adapted) {
              imageUpdateNeeded = true;
              return adapted;
            }

            return m;
          })
      );

      if (imageUpdateNeeded) {
        await this._postRepository.updateImages(
          id,
          JSON.stringify(
            getImageList.map((m) => ({ ...m, path: this.storedPath(m.path) }))
          )
        );
      }

      return getImageList;
    } catch (err: any) {
      return (imagesList || []).filter((m: any) =>
        this.isAllowedMediaPath(m?.path)
      );
    }
  }

  // With local storage updateMedia puts UPLOAD_DIRECTORY in front of a path
  // each time it reads one, so the post keeps the path without it.
  private storedPath(path: string) {
    const directory = process.env.UPLOAD_DIRECTORY;
    return directory && path.startsWith(directory)
      ? path.slice(directory.length)
      : path;
  }

  /**
   * The image in a format and size the platform takes, stored as a new file.
   * Undefined when it goes out as it is. The publish activity has one attempt,
   * so a dropped download is tried again here, and an image that cannot be
   * prepared does not stop the others in the post.
   */
  private async adaptImage<T extends { path: string; url: string }>(
    m: T,
    acceptedImages: PostImageFormat[],
    maxImageSize?: PostImageLimit
  ): Promise<T | undefined> {
    if (
      !needsConversion(m.path, acceptedImages) &&
      !(maxImageSize && isPostImage(m.path))
    ) {
      return undefined;
    }

    for (let attempt = 1; ; attempt++) {
      try {
        // With local storage the file is on this disk, and its web address
        // may be one fetchMediaBuffer refuses (http, a private host).
        // isAllowedMediaPath kept the path inside UPLOAD_DIRECTORY.
        const imageBuffer = /^https?:\/\//.test(m.path)
          ? await fetchMediaBuffer(m.url)
          : await readFile(m.path);

        const fitting = await toFittingImage(
          imageBuffer,
          m.path,
          acceptedImages,
          maxImageSize
        );
        if (!fitting) return undefined;
        const { buffer, mime } = fitting;

        const { path, originalname } = await this.storage.uploadFile({
          buffer,
          mimetype: mime,
          size: buffer.length,
          path: '',
          fieldname: '',
          destination: '',
          stream: new Readable(),
          filename: '',
          originalname: '',
          encoding: '',
        });

        const remote = path.indexOf('http') !== -1;
        return {
          ...m,
          name: originalname,
          url: remote
            ? path
            : process.env.FRONTEND_URL +
              '/' +
              process.env.NEXT_PUBLIC_UPLOAD_STATIC_DIRECTORY +
              path,
          type: 'image',
          path: remote ? path : process.env.UPLOAD_DIRECTORY + path,
        };
      } catch (err: any) {
        if (attempt >= 3) {
          this._logger.warn(
            `Image not prepared for the platform: ${err?.message || err}`
          );
          return undefined;
        }
        await timer(attempt * 500);
      }
    }
  }

  // A media path that is not a remote URL is read straight from the worker's
  // disk, so it has to resolve inside UPLOAD_DIRECTORY. On production every
  // path is an S3 URL and MediaDto already requires one; this is defence in
  // depth for a self-hosted instance (upstream 5f18f1ca6).
  private isAllowedMediaPath(path: unknown) {
    if (typeof path !== 'string' || /^https?:\/\//.test(path)) {
      return true;
    }

    // "http" anywhere else skips the UPLOAD_DIRECTORY prefix, and the
    // providers would then read it relative to the working directory.
    if (path.indexOf('http') > -1) {
      return false;
    }

    const base = resolve(String(process.env.UPLOAD_DIRECTORY));
    const filePath = resolve(process.env.UPLOAD_DIRECTORY + path);
    return filePath.startsWith(base + sep);
  }

  async getPostGroupDebugExport(orgId: string, group: string) {
    const loadAll = await this._postRepository.getPostsByGroup(orgId, group);
    const errors = await this._postRepository.getErrorsByPostIds(
      loadAll.map((p) => p.id)
    );
    const posts = this.arrangePostsByGroup(loadAll, undefined);
    const rootPost = posts[0] as any;

    return {
      type: 'draft' as const,
      shortLink: false,
      date: rootPost.publishDate.toISOString(),
      tags:
        rootPost.tags?.map((t: any) => ({
          value: t.tag.id,
          label: t.tag.name,
        })) || [],
      posts: [
        {
          integration: { id: 'REPLACE_WITH_LOCAL_INTEGRATION_ID' },
          group: rootPost.group,
          settings: JSON.parse(rootPost.settings || '{}'),
          value: posts.map((post) => ({
            content: post.content,
            image: JSON.parse(post.image || '[]'),
            delay: post.delay || 0,
          })),
        },
      ],
      _debug: {
        providerIdentifier: rootPost.integration?.providerIdentifier,
        providerName: rootPost.integration?.name,
        state: rootPost.state,
        error: rootPost.error,
        // Second line of defence: rows written before redaction at the write
        // still hold plaintext tokens, and this export goes straight to a
        // clipboard and into a support thread.
        errors: errors.map((e) => ({
          message: redactSecretsInJson(e.message),
          platform: e.platform,
          body: redactSecretsInJson(e.body),
          createdAt: e.createdAt,
        })),
        originalGroup: group,
        originalPublishDate: rootPost.publishDate,
        exportedAt: new Date().toISOString(),
      },
    };
  }

  // The repository includes the full Integration row (publishing needs the
  // token); the editor API response must not carry credential material — nor
  // the raw Temporal failure in Post.error, only its sentence.
  private stripIntegrationSecrets<
    T extends { integration?: any; error?: string | null }
  >(post: T): T {
    const readable =
      post && 'error' in post
        ? { ...post, error: readablePostError(post.error) }
        : post;
    if (!readable?.integration) {
      return readable;
    }
    const { token, refreshToken, customInstanceDetails, ...integration } =
      readable.integration;
    return { ...readable, integration };
  }

  async getPostsByGroup(orgId: string, group: string) {
    const loadAll = await this._postRepository.getPostsByGroup(orgId, group);
    const posts = this.arrangePostsByGroup(loadAll, undefined);

    // Same shape as `getPost` below, and it needed the same guard: a group that
    // resolves to nothing fell through to `posts[0].integrationId` and threw an
    // unhandled TypeError. Measured on production 2026-09-19: a stale group id
    // answered `{"statusCode":500,"message":"Internal server error"}` while the
    // very same id shape on `/posts/:id` already answered 404. The hardening
    // that fixed `getPost` stopped one function short of its twin.
    if (!posts?.length) {
      throw new NotFoundException('Post not found');
    }

    const batch = posts[0].batchId
      ? await this._postRepository.getPostsByBatch(
          orgId,
          posts[0].batchId,
          group
        )
      : [];

    // The other channels the post was saved with. The editor holds one post
    // per channel, and a channel that repeats differently is a post of its own.
    const siblings = uniqBy(
      Object.values(groupBy(batch, (post) => post.group))
        .map((batchPosts) => this.arrangePostsByGroup(batchPosts, undefined))
        .filter(
          (batchPosts) =>
            batchPosts.length &&
            batchPosts[0].integrationId !== posts[0].integrationId &&
            batchPosts[0].intervalInDays === posts[0].intervalInDays
        ),
      (batchPosts) => batchPosts[0].integrationId
    );

    return {
      ...(await this.groupForEditor(orgId, posts)),
      siblings: await Promise.all(
        siblings.map((batchPosts) =>
          this.groupForEditor(orgId, batchPosts)
        )
      ),
    };
  }

  // A post as the editor loads it: its channel without the tokens.
  private async groupForEditor(
    orgId: string,
    posts: PostWithConditionals[]
  ) {
    return {
      group: posts?.[0]?.group,
      posts: await Promise.all(
        (posts || []).map(async (post) => ({
          ...this.stripIntegrationSecrets(post),
          image: await this.updateMedia(
            orgId,
            post.id,
            JSON.parse(post.image || '[]')
          ),
        }))
      ),
      integrationPicture: posts[0]?.integration?.picture,
      integration: posts[0].integrationId,
      settings: JSON.parse(posts[0].settings || '{}'),
    };
  }

  arrangePostsByGroup(all: any, parent?: string): PostWithConditionals[] {
    const findAll = all
      .filter((p: any) =>
        !parent ? !p.parentPostId : p.parentPostId === parent
      )
      .map(({ integration, ...all }: any) => ({
        ...all,
        ...(!parent ? { integration } : {}),
      }));

    return [
      ...findAll,
      ...(findAll.length
        ? findAll.flatMap((p: any) => this.arrangePostsByGroup(all, p.id))
        : []),
    ];
  }

  async getPost(orgId: string, id: string) {
    const posts = await this.getPostsRecursively(id, true, orgId, true);

    // An id that resolves to nothing used to reach `posts[0].integrationId` and
    // throw an unhandled TypeError — a 500 and a Sentry event for what is just
    // a stale or foreign id. `getPostsRecursively` is org-scoped, so any id
    // belonging to another organization lands here too. Two of the four
    // properties below already had optional chaining, which is how it survived:
    // the hardening stopped halfway. Optional chaining on the other two would
    // be worse than a 404 — it answers with an empty post and the composer
    // renders a blank editor as though the post existed.
    if (!posts?.length) {
      throw new NotFoundException('Post not found');
    }

    return this.groupForEditor(orgId, posts);
  }

  async countFacebookLinks(
    orgId: string,
    integrationId: string,
    date: string,
    exceptGroup?: string
  ) {
    const at = new Date(date);
    if (!integrationId || Number.isNaN(at.getTime())) {
      return { count: 0 };
    }
    return {
      count: countFacebookLinks(
        await this._postRepository.getChannelPostsOfMonth(
          orgId,
          integrationId,
          at,
          exceptGroup
        )
      ),
    };
  }

  async getOldPosts(orgId: string, date: string) {
    return this._postRepository.getOldPosts(orgId, date);
  }

  public async updateTags(orgId: string, post: Post[]): Promise<Post[]> {
    const plainText = JSON.stringify(post);
    const extract = Array.from(
      plainText.match(/\(post:[a-zA-Z0-9-_]+\)/g) || []
    );
    if (!extract.length) {
      return post;
    }

    const ids = (extract || []).map((e) =>
      e.replace('(post:', '').replace(')', '')
    );
    const urls = await this._postRepository.getPostUrls(orgId, ids);
    const newPlainText = ids.reduce((acc, value) => {
      const findUrl = urls?.find?.((u) => u.id === value)?.releaseURL || '';
      return acc.replace(
        new RegExp(`\\(post:${value}\\)`, 'g'),
        findUrl.split(',')[0]
      );
    }, plainText);

    return this.updateTags(orgId, JSON.parse(newPlainText) as Post[]);
  }

  public async checkInternalPlug(
    integration: Integration,
    orgId: string,
    id: string,
    settings: any
  ) {
    const plugs = Object.entries(settings).filter(([key]) => {
      return key.indexOf('plug-') > -1;
    });

    if (plugs.length === 0) {
      return [];
    }

    const parsePlugs = plugs.reduce((all, [key, value]) => {
      const [_, name, identifier] = key.split('--');
      all[name] = all[name] || { name };
      all[name][identifier] = value;
      return all;
    }, {} as any);

    const list: {
      name: string;
      integrations: { id: string }[];
      delay: string;
      active: boolean;
    }[] = Object.values(parsePlugs);

    return (list || []).flatMap((trigger) => {
      return (trigger?.integrations || []).flatMap((int) => ({
        type: 'internal-plug',
        post: id,
        originalIntegration: integration.id,
        integration: int.id,
        plugName: trigger.name,
        orgId: orgId,
        delay: +trigger.delay,
        information: trigger,
      }));
    });
  }

  public async checkPlugs(
    orgId: string,
    providerName: string,
    integrationId: string
  ) {
    const loadAllPlugs = this._integrationManager.getAllPlugs();
    const getPlugs = await this._integrationService.getPlugs(
      orgId,
      integrationId
    );

    const currentPlug = loadAllPlugs.find((p) => p.identifier === providerName);

    return getPlugs
      .filter((plug) => {
        return currentPlug?.plugs?.some(
          (p: any) => p.methodName === plug.plugFunction
        );
      })
      .map((plug) => {
        const runPlug = currentPlug?.plugs?.find(
          (p: any) => p.methodName === plug.plugFunction
        )!;
        return {
          type: 'global',
          plugId: plug.id,
          delay: runPlug.runEveryMilliseconds,
          totalRuns: runPlug.totalRuns,
        };
      });
  }

  async deletePost(orgId: string, group: string) {
    const post = await this._postRepository.deletePost(orgId, group);

    if (post?.id) {
      try {
        const workflows = this._temporalService.client
          .getRawClient()
          ?.workflow.list({
            query: `postId="${post.id}" AND ExecutionStatus="Running"`,
          });

        for await (const executionInfo of workflows) {
          try {
            const workflow =
              await this._temporalService.client.getWorkflowHandle(
                executionInfo.workflowId
              );
            if (
              workflow &&
              (await workflow.describe()).status.name !== 'TERMINATED'
            ) {
              await workflow.terminate();
            }
          } catch (err) {}
        }
      } catch (err) {}
    }

    // Used to answer `{ error: true }` whether the delete worked or the group
    // never existed, so no caller could tell the two apart.
    return { deleted: !!post?.id, id: post?.id ?? null };
  }

  channelsWithRecentAutopost(
    orgId: string,
    integrationIds: string[],
    url: string
  ) {
    return this._postRepository.channelsWithRecentAutopost(
      orgId,
      integrationIds,
      url
    );
  }

  countExistingPosts(orgId: string, ids: string[]) {
    return this._postRepository.countExistingPosts(orgId, ids);
  }

  /**
   * Whether saving these posts would take the organisation past its monthly
   * post allowance. Each post counts against the billing month of its publish
   * date (now when it has none), and a post already counted there is an edit.
   * A draft being scheduled was counted as an edit too, so at 399 of 400 one
   * request scheduled any number of drafts. Without posts (a
   * status change) it asks whether this month has room for one more.
   * `released` are posts of the same save that leave the count (kept as
   * drafts); a post moved to another month leaves its old one.
   */
  async postCapReached(
    orgId: string,
    anchor: Date | string,
    limit: number,
    requested: (Omit<CountedPost, 'date'> & { date?: string | Date })[],
    released: string[] = [],
    tx?: Prisma.TransactionClient
  ) {
    const months = new Map<number, { start: Date; end: Date; total: number }>();
    // A post named without a date (a status change) counts on its own date,
    // and an update keeps a post's state.
    const looked = requested
      .filter((p) => p.id && (!p.date || p.keepsState))
      .map((p) => p.id as string);
    const existing = looked.length
      ? await this._postRepository.getPublishDates(orgId, looked, tx)
      : [];
    const savedOn = new Map(
      existing.map((p) => [p.id, p.publishDate] as const)
    );
    // A draft or a failed post edited with 'update' stays one, out of the
    // count; it was counted as a new post.
    const uncounted = new Set(
      existing
        .filter((p) => p.state !== 'QUEUE' && p.state !== 'PUBLISHED')
        .map((p) => p.id)
    );
    const posts = requested.filter(
      (p) => !(p.keepsState && p.id && uncounted.has(p.id))
    );
    if (requested.length && !posts.length) {
      return false;
    }
    for (const post of posts.length ? posts : [{} as (typeof posts)[number]]) {
      const { start, end } = postsCycleWindow(
        anchor,
        post.date || (post.id && savedOn.get(post.id)) || new Date()
      );
      const month = months.get(+start) || { start, end, total: 0 };
      month.total += posts.length ? 1 : 0;
      months.set(+start, month);
    }
    // Every post the save touches, wherever it is counted now: a month
    // gets the ones saved into it and loses the ones leaving it.
    const touched = [
      ...new Set([
        ...requested.map((p) => p.id).filter((id): id is string => !!id),
        ...released,
      ]),
    ];
    for (const { start, end, total } of months.values()) {
      const count = await this._postRepository.countCountedPosts(
        orgId,
        start,
        end,
        undefined,
        tx
      );
      const leaving = touched.length
        ? await this._postRepository.countCountedPosts(
            orgId,
            start,
            end,
            touched,
            tx
          )
        : 0;
      // Editing posts already counted adds nothing, so it goes through at a
      // full month too; a month that does not grow is never refused; with no
      // posts named, one more has to fit.
      const adding = total - leaving;
      if (total ? adding > 0 && count + adding > limit : count >= limit) {
        return true;
      }
    }
    return false;
  }

  private async refuseOverPostCap(
    tx: Prisma.TransactionClient,
    orgId: string,
    cap: PostCap,
    posts: CountedPost[],
    released: string[] = []
  ) {
    await this._postRepository.lockPostCap(tx, orgId);
    if (
      await this.postCapReached(
        orgId,
        cap.anchor,
        cap.limit,
        posts,
        released,
        tx
      )
    ) {
      throw postCapException();
    }
  }

  // Posts counted against the allowance in the billing month running now,
  // as postCapReached counts them: the trial bar's "Posts 4 / 15".
  async countedPostsNow(orgId: string, anchor: Date | string) {
    const { start, end } = postsCycleWindow(anchor);
    return this._postRepository.countCountedPosts(orgId, start, end);
  }

  async countPostsFromDay(orgId: string, date: Date) {
    return this._postRepository.countPostsFromDay(orgId, date);
  }

  getPostByForWebhookId(id: string, integrationId: string) {
    return this._postRepository.getPostByForWebhookId(id, integrationId);
  }

  async startWorkflow(
    taskQueue: string,
    postId: string,
    orgId: string,
    state: State
  ) {
    // This call is the newest word on the post: a retry left by an earlier
    // one must not start it again afterwards.
    this.forgetStartRetry(postId);

    try {
      const workflows = this._temporalService.client
        .getRawClient()
        ?.workflow.list({
          query: `postId="${postId}" AND ExecutionStatus="Running"`,
        });

      for await (const executionInfo of workflows) {
        try {
          const workflow = await this._temporalService.client.getWorkflowHandle(
            executionInfo.workflowId
          );
          if (
            workflow &&
            (await workflow.describe()).status.name !== 'TERMINATED'
          ) {
            await workflow.terminate();
          }
        } catch (err) {}
      }
    } catch (err) {}

    if (state === 'DRAFT') {
      return;
    }

    // Only a queue a worker reads. Anything else is taken from the post's
    // channel: a run started on an unknown queue waits there for ever.
    let queue = taskQueue;
    if (!isPublishQueue(queue)) {
      let fromChannel = '';
      try {
        fromChannel = publishQueueOf(
          (await this._postRepository.getPostById(postId, orgId))?.integration
            ?.providerIdentifier
        );
      } catch (err) {}
      console.error(
        `[posts] "${taskQueue}" is not a publish queue (post ${postId}); the channel's is "${fromChannel}"`
      );
      if (!isPublishQueue(fromChannel)) {
        return;
      }
      queue = fromChannel;
    }

    const asked = Date.now();
    try {
      await this.startPublishRun(queue, postId, orgId);
    } catch (err: any) {
      // The post stays saved. It is started again shortly (retryStart), and
      // the hourly sweep for missed posts is behind that; without this line
      // nothing said why it was late.
      console.error(
        `[posts] could not start the publish workflow for ${postId}: ${
          err?.message || err
        }`
      );
      this.retryStart(queue, postId, orgId, 0, asked);
    }
  }

  private async startPublishRun(queue: string, postId: string, orgId: string) {
    await this._temporalService.client
      .getRawClient()
      ?.workflow.start('postWorkflowV110', {
        workflowId: `post_${postId}`,
        taskQueue: 'main',
        workflowIdConflictPolicy: 'TERMINATE_EXISTING',
        args: [
          {
            taskQueue: queue,
            postId: postId,
            organizationId: orgId,
          },
        ],
        typedSearchAttributes: new TypedSearchAttributes([
          {
            key: postIdSearchParam,
            value: postId,
          },
          {
            key: organizationId,
            value: orgId,
          },
        ]),
      });
  }

  private forgetStartRetry(postId: string) {
    const waiting = this._startRetries.get(postId);
    if (waiting) {
      clearTimeout(waiting);
      this._startRetries.delete(postId);
    }
  }

  // Whether a publish run of this post that began at or after `since` is
  // running. A start that reported a failure may still have reached Temporal
  // (the answer was lost), and a later save, in this process or another, may
  // have started the post since. Either way a retry has nothing to do, and
  // starting again would end a run that may be publishing at this moment.
  private async runningSince(postId: string, since: number) {
    try {
      const run = await this._temporalService.client.getWorkflowHandle(
        `post_${postId}`
      );
      const described = await run.describe();
      return (
        described.status.name === 'RUNNING' &&
        new Date(described.startTime).getTime() >= since
      );
    } catch (err) {
      // No run by that name, or Temporal did not answer: the start below
      // creates it, or fails and is tried again.
      return false;
    }
  }

  // Lives in this process only: should it end first, the hourly sweep starts
  // the post. `asked` is when the start that failed was sent.
  private retryStart(
    queue: string,
    postId: string,
    orgId: string,
    attempt: number,
    asked: number
  ) {
    if (attempt >= START_RETRY_WAITS_MS.length) {
      console.error(
        `[posts] the publish workflow for ${postId} did not start after ${START_RETRY_WAITS_MS.length} more tries; the hourly sweep takes it from here`
      );
      return;
    }
    const timer = setTimeout(async () => {
      this._startRetries.delete(postId);
      try {
        // Published, deleted or turned into a draft since: nothing to start.
        const current = await this._postRepository.getCurrentState(postId);
        if (current?.state !== 'QUEUE') {
          return;
        }
        if (await this.runningSince(postId, asked)) {
          return;
        }
        await this.startPublishRun(queue, postId, orgId);
        console.error(
          `[posts] the publish workflow for ${postId} started on try ${attempt + 2}`
        );
      } catch (err) {
        this.retryStart(queue, postId, orgId, attempt + 1, asked);
      }
    }, START_RETRY_WAITS_MS[attempt]);
    timer.unref?.();
    this._startRetries.set(postId, timer);
  }

  /**
   * Server-side validation that used to live on the client (`checkValidity` +
   * the manage modal loop). Runs the provider's settings DTO validation, the
   * provider `checkValidity` (media rules) and the empty-content / too-long
   * character checks. Returns one result per post so the frontend can show the
   * same toasts it did before — and so `/posts` can refuse to create invalid
   * posts.
   */
  async validatePosts(
    orgId: string,
    posts: Array<{
      integration: { id: string };
      value: Array<{
        content?: string;
        image?: Array<{
          path: string;
          alt?: string;
          thumbnail?: string;
          thumbnailTimestamp?: number;
        }>;
      }>;
      settings?: any;
    }>
  ) {
    // Both routes read the body as `any`, so a non-array here used to die on
    // `.map` as a 500.
    if (posts != null && !Array.isArray(posts)) {
      throw new BadRequestException('posts must be an array');
    }
    // Each post's value is a list too; `value: {}` died on `.map`.
    if (
      (posts || []).some(
        (post) => post?.value != null && !Array.isArray(post.value)
      )
    ) {
      throw new BadRequestException('Each post value must be an array');
    }
    // The same limits as CreatePostDto, before anything is done with the
    // lists. This runs on the raw body: a provider's check opened one
    // download per picture, all at once, and a single request naming the
    // same picture a hundred thousand times filled the worker's memory.
    if ((posts || []).length > MAX_POSTS_PER_REQUEST) {
      throw new BadRequestException(
        `At most ${MAX_POSTS_PER_REQUEST} channels in one request`
      );
    }
    for (const post of posts || []) {
      if ((post?.value || []).length > MAX_ITEMS_PER_POST) {
        throw new BadRequestException(
          `At most ${MAX_ITEMS_PER_POST} posts and comments per channel`
        );
      }
      for (const item of post?.value || []) {
        if (item?.image != null && !Array.isArray(item.image)) {
          throw new BadRequestException('Each post image must be an array');
        }
        if ((item?.image || []).length > MAX_MEDIA_IN_BODY) {
          throw new BadRequestException(
            `At most ${MAX_MEDIA_PER_ITEM} media files in one post`
          );
        }
      }
    }

    const integrationsById = new Map(
      (
        await this._integrationService.getIntegrationsByIds(orgId, [
          ...new Set(
            (posts || []).map((post) => post?.integration?.id).filter(Boolean)
          ),
        ])
      ).map((integration) => [integration.id, integration])
    );

    return Promise.all(
      (posts || []).map(async (post) => {
        const integration = integrationsById.get(post?.integration?.id);

        if (!integration) {
          // The feature report keeps the code, never the message: with a bare
          // HTTP_400 it did not say why the assistant was refused.
          throw new BadRequestException({
            statusCode: 400,
            message: `Integration with id ${post?.integration?.id} not found`,
            error: 'Bad Request',
            code: 'channel_not_found',
          });
        }

        const provider = this._integrationManager.getSocialIntegration(
          integration.providerIdentifier
        );

        let additionalSettings: any[] = [];
        try {
          additionalSettings = JSON.parse(
            integration.additionalSettings || '[]'
          );
        } catch {
          additionalSettings = [];
        }

        const settings = post.settings || {};
        const media = (post.value || []).map((p) => p.image || []);

        // Settings DTO validation — mirrors the client `form.trigger()`.
        let valid = true;
        let settingsError = '';
        let settingsField = '';
        if (provider?.dto) {
          const instance = plainToInstance(provider.dto, settings, {
            enableImplicitConversion: true,
          });
          const validationErrors = await validate(instance as object, {
            skipMissingProperties: false,
          });
          settingsError = this.firstValidationError(validationErrors);
          settingsField = validationErrors[0]?.property || '';
          valid = validationErrors.length === 0;
        }

        // Provider-specific media validation (the old client `checkValidity`).
        // A post over the limit gets no check of its files: some checks
        // download each one. Instagram's own words say how many to remove.
        let errors: string | true = true;
        let checkFailed = false;
        const overLimit = media.find((list) => list.length > MAX_MEDIA_PER_ITEM);
        if (overLimit) {
          errors = integration.providerIdentifier.startsWith('instagram')
            ? instagramOverLimit(overLimit.length)
            : `At most ${MAX_MEDIA_PER_ITEM} media files in one post`;
        } else {
          try {
            errors = await provider.checkValidity(
              media,
              settings,
              additionalSettings
            );
          } catch (err: any) {
            errors = err?.message || 'Invalid media';
            checkFailed = true;
          }
        }

        // A comment made of a file alone, on a platform whose comments need
        // text: said here, not after the post is already out.
        if (errors === true && provider.commentWithoutText) {
          for (const comment of (post.value || []).slice(1)) {
            const files = comment.image || [];
            if (
              files.length &&
              !stripHtmlValidation('normal', comment.content || '', true).trim()
            ) {
              errors = provider.commentWithoutText(files);
              if (errors !== true) break;
            }
          }
        }

        if (
          errors === true &&
          valid &&
          // Any truthy value, as publishing reads it: the API also takes "true".
          settings.is_trial_reel &&
          settings.post_type === 'post' &&
          !(await this.takesTrialReels(
            orgId,
            integration.id,
            provider,
            media[0]?.[0]?.path
          ))
        ) {
          errors = TRIAL_REEL_REFUSED;
        }

        const maximumCharacters = provider.maxLength(additionalSettings);
        // Items after the first are comments, which can have a smaller limit.
        const commentMaximumCharacters =
          provider.commentMaxLength?.() ?? maximumCharacters;
        const emptyContent = (post.value || []).some((a) => {
          const strip = stripHtmlValidation('normal', a.content || '', true);
          return strip.length === 0 && (a.image || []).length === 0;
        });

        // Counted the way the platform counts (links as 23 on X/Mastodon,
        // graphemes on Bluesky). This used to take max(weighted, raw length),
        // which threw the link weighting away.
        const limitOf = (index: number) =>
          (index > 0 ? commentMaximumCharacters : maximumCharacters) || 1000000;
        const tooLongAt = (post.value || []).findIndex((a, index) => {
          const strip = stripHtmlValidation('normal', a.content || '', true);
          return (
            providerTextLength(integration.providerIdentifier, strip) >
            limitOf(index)
          );
        });
        const tooLong = tooLongAt > -1;

        return {
          id: integration.id,
          identifier: integration.providerIdentifier,
          name: integration.customName || integration.name,
          valid,
          settingsError,
          errors,
          emptyContent,
          tooLong,
          // More files than any platform takes: refused on every save, a
          // draft too, where the channel's own checks wait until scheduling.
          tooManyMedia: !!overLimit,
          maximumCharacters,
          // Which part is over its limit: a comment can have a smaller one.
          tooLongReason: tooLong
            ? `the ${tooLongAt ? 'comment' : 'text'} is longer than ${limitOf(
                tooLongAt
              )} characters`
            : '',
          code: refusalCode({
            identifier: integration.providerIdentifier,
            emptyContent,
            valid,
            settingsField,
            errors,
            checkFailed,
            tooLong,
          }),
        };
      })
    );
  }

  /**
   * False only when the platform said this account has no Trial Reels. The
   * answer is kept, because this runs on every save: a day for a yes, ten
   * minutes for a no, so that an account which has just got them can go on.
   */
  private async takesTrialReels(
    orgId: string,
    integrationId: string,
    provider: SocialProvider,
    videoUrl?: string
  ): Promise<boolean> {
    if (!provider.trialReelSupport || !videoUrl?.startsWith('https://')) {
      return true;
    }
    try {
      const key = `trial-reel:${integrationId}`;
      const known = await ioRedis.get(key);
      if (known) {
        return known === 'yes';
      }
      const channel = await this._integrationService.getIntegrationById(
        orgId,
        integrationId
      );
      if (!channel || channel.refreshNeeded) {
        return true;
      }
      const answer = await provider.trialReelSupport(
        channel.internalId,
        AuthService.decryptIntegrationToken(channel.token),
        videoUrl
      );
      if (answer !== 'unknown') {
        await ioRedis.set(key, answer, 'EX', answer === 'yes' ? 86_400 : 600);
      }
      return answer !== 'no';
    } catch {
      return true;
    }
  }

  queuedPostsDueBetween(from: Date, to: Date) {
    return this._postRepository.queuedPostsDueBetween(from, to);
  }

  /**
   * What would stop a scheduled post, by the same checks as on scheduling:
   * the rules, or the account, may have changed since. Null when nothing
   * would; 'unknown' when the check itself failed, which is not the post's
   * fault and must not alarm the customer.
   */
  async problemOfScheduledPost(
    orgId: string,
    postId: string
  ): Promise<{ channel: string; reason: string } | 'unknown' | null> {
    const posts = await this.getPostsRecursively(postId, false, orgId, true);
    if (!posts.length || posts[0].state !== 'QUEUE') {
      return null;
    }
    const [check] = await this.validatePosts(orgId, [
      {
        integration: { id: posts[0].integrationId },
        settings: JSON.parse(posts[0].settings || '{}'),
        value: posts.map((post) => ({
          content: post.content,
          image: JSON.parse(post.image || '[]'),
        })),
      },
    ]);
    if (!check?.code) {
      return null;
    }
    if (check.code.endsWith('.media.check_failed')) {
      return 'unknown';
    }
    const reason = check.emptyContent
      ? 'the post has no text and no media'
      : !check.valid
      ? check.settingsError || 'a setting is missing'
      : check.errors !== true
      ? check.errors
      : check.tooLongReason;
    return { channel: check.name, reason: reason.trim().replace(/\.+$/, '') };
  }

  /** Returns the first class-validator message (incl. nested children), or ''. */
  private firstValidationError(errors: any[]): string {
    for (const e of errors || []) {
      if (e?.constraints) {
        return Object.values(e.constraints as Record<string, string>)[0] || '';
      }
      const child = e?.children?.length
        ? this.firstValidationError(e.children)
        : '';
      if (child) {
        return child;
      }
    }
    return '';
  }

  // A published post put back in the queue keeps its past date, so the
  // workflow publishes it again at once. Only on an explicit `republish`; the
  // message is the confirmation an API or agent caller never saw
  // (upstream b6310364).
  private guardAgainstRepublish(
    post: {
      state: State;
      publishDate: Date;
      integration?: {
        name?: string;
        customName?: string | null;
        providerIdentifier: string;
      } | null;
    } | null,
    howToEdit: string
  ) {
    if (post?.state !== 'PUBLISHED') {
      return;
    }
    throw new BadRequestException(
      `This post was already published on ${dayjs
        .utc(post.publishDate)
        .format(
          'YYYY-MM-DD HH:mm'
        )} UTC. Saving it this way would publish it again to ${
        post.integration?.customName ||
        post.integration?.name ||
        post.integration?.providerIdentifier ||
        'the channel'
      }. To edit it without publishing again, ${howToEdit}. To publish it again on purpose, send republish: true.`
    );
  }

  /**
   * The nightly sweep removes the files of media deleted from the
   * library, so a post saved with one in the moment between the sweep's last
   * look and the removal lost its picture. A deleted picture cannot be added
   * to a post; one the post already had stays, so old posts remain editable.
   */
  private async refuseDeletedPictures(
    orgId: string,
    body: CreatePostDto,
    editedIds: string[]
  ) {
    const images = (body.posts || []).flatMap((post) =>
      (post.value || []).flatMap(
        (value) => (value.image || []) as { id?: string; path?: string }[]
      )
    );
    if (!images.length) {
      return;
    }
    const had = await this._postRepository.imagesOf(orgId, editedIds);
    const added = images.filter(
      (i) =>
        !(i?.id && had.ids.has(i.id)) && !(i?.path && had.paths.has(i.path))
    );
    const deleted = await this._mediaService.deletedFromLibrary(
      orgId,
      added.map((i) => i?.id).filter(Boolean) as string[],
      added.map((i) => i?.path).filter(Boolean) as string[]
    );
    if (deleted.length) {
      throw new BadRequestException(
        'A picture in this post was deleted from your media library. Add it again or pick another one.'
      );
    }
  }

  // The assistant and Auto Post name a picture by its address, with an id made
  // up on the way. Saved as it came, "Edit design" could not find the file,
  // and the assistant copied the same id into the next post.
  private async useLibraryIds(orgId: string, body: CreatePostDto) {
    for (const post of body.posts || []) {
      for (const value of post.value || []) {
        value.image = await Promise.all(
          (value.image || []).map(async (picture) => {
            if (!picture?.path || LIBRARY_ID.test(picture.id)) {
              return picture;
            }
            const row = await this._mediaService.getMediaByPathOrg(
              orgId,
              picture.path
            );
            return row && !row.deletedAt ? { ...picture, id: row.id } : picture;
          })
        );
      }
    }
  }

  async createPost(
    orgId: string,
    body: CreatePostDto,
    creationMethod: CreationMethod,
    cap?: PostCap
  ): Promise<any[]> {
    // Every date it saves on, the request's and each channel's ("now" posts
    // go out now): a year out of range was saved, and counted as this month.
    for (const post of body.posts || []) {
      if (
        saveTypeOfPost(body, post) !== 'now' &&
        !isPostDate(post.date || body.date)
      ) {
        throw new BadRequestException('Invalid date');
      }
    }

    // Two people editing one post: the later save used to replace the
    // earlier one without a word, and an agency lost a colleague's changes.
    const editedIds = (body.posts || []).flatMap((post) =>
      (post.value || []).map((value) => value.id).filter(Boolean)
    ) as string[];
    await this.refuseDeletedPictures(orgId, body, editedIds);

    // Each channel against the version it was read at.
    const versions = (body.posts || [])
      .map((post) => ({
        ids: (post.value || [])
          .map((value) => value.id)
          .filter(Boolean) as string[],
        expectedUpdatedAt: post.expectedUpdatedAt || body.expectedUpdatedAt,
      }))
      .filter((v): v is PostVersion => !!v.ids.length && !!v.expectedUpdatedAt);
    // Refused here before any work is done; the write below checks again
    // with the rows locked, which is what stops two saves at once.
    if (versions.length) {
      await this._postRepository.refuseIfChangedSince(orgId, versions);
    }

    // Every post of the request is checked before the first one is written.
    if (!body.republish) {
      for (const post of body.posts) {
        const kind = saveTypeOfPost(body, post);
        const existingId = post.value?.[0]?.id;
        if (existingId && (kind === 'now' || kind === 'schedule')) {
          this.guardAgainstRepublish(
            await this._postRepository.getPostById(existingId, orgId),
            `save it with type 'update'`
          );
        }
      }
    }

    await this.useLibraryIds(orgId, body);

    // Content first: shortening links calls out, and that must not happen
    // while the rows are locked.
    for (const post of body.posts) {
      const provider = this._integrationManager.getSocialIntegration(
        (post.settings as any)?.__type
      );
      const removeLinks = !!provider?.stripLinks?.();

      const messages = (post.value || []).map((p) => p.content);
      // No point shortlinking links on platforms that strip them out anyway
      const updateContent =
        !body.shortLink || removeLinks
          ? messages
          : await this._shortLinkService.convertTextToShortLinks(
              orgId,
              messages
            );

      post.value = (post.value || []).map((p, i) => ({
        ...p,
        content: removeLinks ? stripLinks(updateContent[i]) : updateContent[i],
      }));
    }

    // Every channel in one transaction, behind the locks and the version
    // check of lockForSave. Written one transaction per channel, a save refused (or
    // failing) on the second channel left the first one saved, and already
    // publishing.
    // "Now" once, for the count and the save alike: counted to the second
    // and saved to the minute, a post at the start of a billing month
    // counted in one month and was saved in the one before.
    const now = dayjs().format('YYYY-MM-DDTHH:mm:00');
    const counted = cap ? postsCountedBy(body, true, undefined, now) : [];
    const written = await this._postRepository.transaction(async (tx) => {
      // The guard counted outside any lock, so two saves at once could both
      // take the last post of the month. Counted again here, behind a
      // lock of the organisation taken before the rows'.
      if (cap && counted.length) {
        await this.refuseOverPostCap(
          tx,
          orgId,
          cap,
          counted,
          postsReleasedBy(body)
        );
      }
      await this._postRepository.lockForSave(tx, orgId, editedIds, versions);

      // The channels of one save share a batch, so opening one of them in the
      // editor brings the others (an edited post keeps its own batch).
      const batchId = uuidv4();
      const saved = [];
      for (const post of body.posts) {
        const kind = saveTypeOfPost(body, post) as CreatePostDto['type'];
        const { posts } = await this._postRepository.createOrUpdatePost(
          kind,
          orgId,
          kind === 'now' ? now : post.date || body.date,
          post,
          post.tags || body.tags,
          creationMethod,
          body.inter,
          tx,
          batchId
        );
        saved.push({ post, posts });
      }
      return saved;
    });

    const postList = [];
    for (const { post, posts } of written) {
      if (!posts?.length) {
        return [] as any[];
      }
      const kind = saveTypeOfPost(body, post);

      // The publish guard skips a post that already has a release, so a
      // republish saved with "Update" (type 'schedule') went nowhere. Clear it,
      // as "Post now" on a published post already did in the workflow.
      if (body.republish && kind !== 'draft' && kind !== 'update') {
        await this._postRepository.clearReleases(
          orgId,
          posts.map((p) => p.id)
        );
      }

      if (kind !== 'update') {
        this.startWorkflow(
          publishQueueOf(post.settings.__type),
          posts[0].id,
          orgId,
          posts[0].state
        ).catch((err) => {});
      }

      Sentry.metrics.count('post_created', 1);
      postList.push({
        postId: posts[0].id,
        integration: post.integration.id,
      });
    }

    return postList;
  }

  getOwnPosts(orgId: string, platform?: string) {
    return this._postRepository.getOwnPosts(orgId, platform);
  }

  async separatePosts(content: string, len: number, orgId?: string) {
    return this._openaiService.separatePosts(content, len, orgId);
  }

  async changeState(id: string, state: State, err?: any, body?: any) {
    return this._postRepository.changeState(id, state, err, body);
  }

  async changePostStatus(
    orgId: string,
    id: string,
    status: 'draft' | 'schedule',
    republish = false,
    cap?: PostCap
  ) {
    const getPostById = await this._postRepository.getPostById(id, orgId);
    if (!getPostById) {
      throw new NotFoundException('Post not found');
    }
    if (status === 'schedule' && !republish) {
      this.guardAgainstRepublish(getPostById, 'leave its status as it is');
    }

    const state: State = status === 'draft' ? 'DRAFT' : 'QUEUE';
    await this._postRepository.transaction(async (tx) => {
      // Counted and scheduled behind one lock, like a save.
      if (cap && state === 'QUEUE') {
        await this.refuseOverPostCap(tx, orgId, cap, [{ id }]);
      }
      await this._postRepository.changeState(
        id,
        state,
        undefined,
        undefined,
        tx
      );
    });
    // The publish guard returns a saved release instead of publishing, so a
    // republish through the public API reported success and sent nothing.
    // The editor's republish clears it the same way.
    if (status === 'schedule' && republish) {
      // The whole thread: comments with a saved release were skipped and
      // reported under the old post.
      await this._postRepository.clearGroupReleases(orgId, getPostById.group);
    }

    try {
      await this.startWorkflow(
        publishQueueOf(getPostById.integration.providerIdentifier),
        getPostById.id,
        orgId,
        state
      );
    } catch (err) {}

    return { id, state };
  }

  async changeDate(
    orgId: string,
    id: string,
    date: string,
    action: 'schedule' | 'update' = 'update',
    republish = false,
    cap?: PostCap
  ) {
    // Both used to surface as 500s: garbage reached Prisma as Invalid Date, and
    // a post from another org (or none) came back null.
    // And a date the database cannot hold (years out of range) was a 500.
    if (typeof date !== 'string' || !isPostDate(date)) {
      throw new BadRequestException('Invalid date');
    }

    const getPostById = await this._postRepository.getPostById(id, orgId);
    if (!getPostById) {
      throw new NotFoundException('Post not found');
    }
    if (action === 'schedule' && !republish) {
      this.guardAgainstRepublish(getPostById, `use action 'update'`);
    }

    // A post that counts (scheduled, or scheduled by this move) counts
    // against the month it moves to: moving one from an emptier month into
    // a full one went past the allowance. A draft stays
    // a draft whatever the action (the calendar drags drafts with
    // "schedule"), and a failed post moved with "update" stays out of the
    // count.
    // schedule: Set status to QUEUE and change date (reschedule the post)
    // update: Just change the date without changing the status
    const newDate = await this._postRepository.transaction(async (tx) => {
      // Counted and moved behind one lock: two moves at once both found the
      // last post of the month free; and the state is read behind it too, or
      // a draft scheduled meanwhile moved as a draft.
      let state = getPostById.state;
      if (cap) {
        await this._postRepository.lockPostCap(tx, orgId);
        state =
          (await this._postRepository.getPostState(tx, orgId, id)) || state;
        const counts =
          state === 'QUEUE' ||
          state === 'PUBLISHED' ||
          (action === 'schedule' && state !== 'DRAFT');
        if (
          counts &&
          (await this.postCapReached(
            orgId,
            cap.anchor,
            cap.limit,
            [{ id, date }],
            [],
            tx
          ))
        ) {
          throw postCapException();
        }
      }
      return this._postRepository.changeDate(
        orgId,
        id,
        date,
        state === 'DRAFT',
        action,
        tx
      );
    });

    // A new date for a post still waiting to go out has to reach its
    // workflow, which otherwise kept sleeping until the old time and
    // published then. A published post only changes on the
    // calendar.
    const waiting = getPostById.state === 'QUEUE' && !getPostById.releaseId;
    if (action === 'schedule' || waiting) {
      try {
        await this.startWorkflow(
          publishQueueOf(getPostById.integration.providerIdentifier),
          getPostById.id,
          orgId,
          getPostById.state === 'DRAFT' ? 'DRAFT' : 'QUEUE'
        );
      } catch (err) {}
    }

    return newDate;
  }

  async generatePostsDraft(orgId: string, body: CreateGeneratedPostsDto) {
    const getAllIntegrations = (
      await this._integrationService.getIntegrationsList(orgId)
    ).filter((f) => !f.disabled && f.providerIdentifier !== 'reddit');

    // const posts = chunk(body.posts, getAllIntegrations.length);
    const allDates = dayjs()
      .isoWeek(body.week)
      .year(body.year)
      .startOf('isoWeek');

    const dates = [...new Array(7)].map((_, i) => {
      return allDates.add(i, 'day').format('YYYY-MM-DD');
    });

    const findTime = (): string => {
      const totalMinutes = Math.floor(Math.random() * 144) * 10;

      // Convert total minutes to hours and minutes
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;

      // Format hours and minutes to always be two digits
      const formattedHours = hours.toString().padStart(2, '0');
      const formattedMinutes = minutes.toString().padStart(2, '0');
      const randomDate =
        shuffle(dates)[0] + 'T' + `${formattedHours}:${formattedMinutes}:00`;

      if (dayjs(randomDate).isBefore(dayjs())) {
        return findTime();
      }

      return randomDate;
    };

    for (const integration of getAllIntegrations) {
      for (const toPost of body.posts) {
        const group = makeId(10);
        const randomDate = findTime();

        await this.createPost(
          orgId,
          {
            type: 'draft',
            date: randomDate,
            order: '',
            shortLink: false,
            tags: [],
            posts: [
              {
                group,
                integration: {
                  id: integration.id,
                },
                settings: {
                  __type: integration.providerIdentifier as any,
                  title: '',
                  tags: [],
                  subreddit: [],
                },
                value: [
                  ...toPost.list.map((l) => ({
                    id: '',
                    content: l.post,
                    delay: 0,
                    image: [] as never[],
                  })),
                  {
                    id: '',
                    delay: 0,
                    content: `Check out the full story here:\n${
                      body.postId || body.url
                    }`,
                    image: [],
                  },
                ],
              },
            ],
          },
          'WEB'
        );
      }
    }
  }

  findAllExistingCategories() {
    return this._postRepository.findAllExistingCategories();
  }

  findAllExistingTopicsOfCategory(category: string) {
    return this._postRepository.findAllExistingTopicsOfCategory(category);
  }

  findPopularPosts(category: string, topic?: string) {
    return this._postRepository.findPopularPosts(category, topic);
  }

  async findFreeDateTime(orgId: string, integrationId?: string) {
    const times = await this._integrationService.findFreeDateTime(
      orgId,
      integrationId
    );
    // No posting times means a channel outside this org, an unknown id, or an
    // org without channels. Walking the calendar would then never find a slot
    // and loop forever, one query per day.
    if (!times.length) {
      throw new NotFoundException('No posting times for this channel');
    }
    return this.findFreeDateTimeFrom(orgId, times);
  }

  async createPopularPosts(post: {
    category: string;
    topic: string;
    content: string;
    hook: string;
  }) {
    return this._postRepository.createPopularPosts(post);
  }

  // Walks the calendar a week at a time. Each slot's moment comes from its
  // own zone, so a week's candidates are built from the calendar days around
  // it (a zone far ahead or behind UTC puts a day's slot on the neighbouring
  // UTC day) and only those inside the week are taken.
  private async findFreeDateTimeFrom(
    orgId: string,
    times: PostingTime[]
  ): Promise<string> {
    const now = dayjs.utc();
    const today = now.startOf('day');
    // A year ahead is far past any real calendar; stop there rather than spin.
    for (let week = 0; week < 53; week++) {
      const from = today.add(week * 7, 'day');
      const to = from.add(7, 'day');
      const candidates = uniqBy(
        [...Array(9).keys()].flatMap((d) =>
          times.map((slot) =>
            postingTimeOn(slot, from.add(d - 1, 'day').format('YYYY-MM-DD'))
          )
        ),
        (date) => date.valueOf()
      )
        .filter((date) => date.isAfter(now) && date.isBefore(to))
        .sort((x, y) => x.valueOf() - y.valueOf());
      if (!candidates.length) {
        continue;
      }
      const taken = new Set(
        (
          await this._postRepository.findTakenDates(
            orgId,
            candidates.map((date) => date.toDate())
          )
        ).map((date) => date.getTime())
      );
      const free = candidates.find((date) => !taken.has(date.valueOf()));
      if (free) {
        return free.format('YYYY-MM-DDTHH:mm:00');
      }
    }
    throw new NotFoundException('No free slot in the next year');
  }

  getComments(postId: string) {
    return this._postRepository.getComments(postId);
  }

  getTags(orgId: string) {
    return this._postRepository.getTags(orgId);
  }

  createTag(orgId: string, body: CreateTagDto) {
    return this._postRepository.createTag(orgId, body);
  }

  async editTag(id: string, orgId: string, body: CreateTagDto) {
    const tag = await this._postRepository.editTag(id, orgId, body);
    if (!tag) {
      throw new NotFoundException('Tag not found');
    }
    return tag;
  }

  async deleteTag(id: string, orgId: string) {
    const tag = await this._postRepository.deleteTag(id, orgId);
    if (!tag) {
      throw new NotFoundException('Tag not found');
    }
    return tag;
  }

  async isOrganisationPost(orgId: string, postId: string) {
    return !!(await this._postRepository.getPostById(postId, orgId));
  }

  async createComment(
    orgId: string,
    userId: string,
    postId: string,
    comment: string
  ) {
    // The post must belong to the caller's org — otherwise a user could
    // inject comments onto another org's post (they surface on that org's
    // shared preview).
    const post = await this._postRepository.getPostById(postId, orgId);
    if (!post) {
      // A plain Error here answered 500 for another org's post.
      throw new NotFoundException('Post not found');
    }
    return this._postRepository.createComment(orgId, userId, postId, comment);
  }
}
