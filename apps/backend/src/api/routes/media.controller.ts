import { AltTextDto } from '@gitroom/nestjs-libraries/dtos/media/alt-text.dto';
import { noImageCredits } from '@gitroom/nestjs-libraries/services/trial-limit-refusal';
import { Throttle } from '@nestjs/throttler';
import {
  Body,
  BadRequestException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Logger,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  UsePipes,
} from '@nestjs/common';
import { AccountAgeGuard } from '@gitroom/backend/services/auth/account-age.guard';
import { TrialAiDailyGuard } from '@gitroom/backend/services/auth/trial-ai-daily.guard';
import { UploadSlotsGuard } from '@gitroom/backend/services/auth/upload-slots.guard';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import {
  AuthorizationActions,
  Sections,
} from '@gitroom/nestjs-libraries/services/auth/permission.exception.class';
import { Request, Response } from 'express';
import { isAiOutage } from '@gitroom/nestjs-libraries/openai/ai-outage';
import { AI_UNAVAILABLE } from '@gitroom/backend/api/routes/ai.unavailable.exception';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { Organization } from '@prisma/client';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { ApiTags } from '@nestjs/swagger';
import handleR2Upload from '@gitroom/nestjs-libraries/upload/r2.uploader';
import {
  forgetUpload,
  ownsUpload,
  recordUploadOwner,
  reservePart,
  uploadPairOf,
} from '@gitroom/nestjs-libraries/upload/multipart.owner';
import handleS3Upload from '@gitroom/nestjs-libraries/upload/s3.uploader';
import { FileInterceptor } from '@nestjs/platform-express';
import { CustomFileValidationPipe } from '@gitroom/nestjs-libraries/upload/custom.upload.validation';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { SaveMediaInformationDto } from '@gitroom/nestjs-libraries/dtos/media/save.media.information.dto';
import { VideoDto } from '@gitroom/nestjs-libraries/dtos/videos/video.dto';
import { VideoFunctionDto } from '@gitroom/nestjs-libraries/dtos/videos/video.function.dto';
import { GeneratePostDesignDto } from '@gitroom/nestjs-libraries/dtos/media/generate.post.design.dto';
import { GeneratePostCarouselDto } from '@gitroom/nestjs-libraries/dtos/media/generate.post.carousel.dto';
import { CaptionsService } from '@gitroom/nestjs-libraries/videos/captions/captions.service';
import { VideoMontageService } from '@gitroom/nestjs-libraries/videos/montage/montage.service';
import { MontageRequest } from '@gitroom/nestjs-libraries/videos/montage/montage.plan';
import { createHash } from 'crypto';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import {
  isPexelsAssetUrl,
  pexelsApiUrl,
  pexelsPhotoHits,
  pexelsVideoHits,
} from '@gitroom/nestjs-libraries/media/pexels';
import {
  isUnsplashAssetUrl,
  unsplashApiUrl,
  creditLinesFromClient,
  unsplashCredit,
  unsplashPhotoHits,
} from '@gitroom/nestjs-libraries/media/unsplash';
import {
  BrandVoiceCheckDto,
  AiChatDto,
  AiEditTextDto,
  SuggestHashtagsDto,
  RefineDesignDto,
  RetouchDto,
  SaveCanvasJsonDto,
  SaveDesignSpecDto,
  TemplateSearchDto,
} from '@gitroom/nestjs-libraries/studio/studio.dto';
import { StudioSpec } from '@gitroom/nestjs-libraries/studio/studio-spec';

// Express turns a repeated query param (`?q=a&q=b`) into an array, so a
// `: string` annotation on @Query is a lie the caller controls: string methods
// then throw and 500 the endpoint. Collapse to a single string at the edge.
const queryString = (value: unknown): string => {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first : '';
};

const queryPage = (value: unknown): number => {
  const parsed = Number(queryString(value));
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : 1;
};

// A model that answers without an image used to come back as 201 with the
// body `false`, which the design editor took for a result and showed as an
// empty picture.
const NO_IMAGE_MESSAGE = 'The image could not be generated, please try again';

// One file name, no directories: letters, digits, dot, dash, underscore, and
// not starting with a dot.
export const isSafeStoredName = (name: string) =>
  typeof name === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/.test(name);

// An image prompt goes to the model on our key (and is first rewritten by a
// text model for some callers): a few paragraphs at most, never a document.
export const MAX_IMAGE_PROMPT = 4000;
export const requireBoundedPrompt = (prompt: unknown) => {
  if (
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    prompt.length > MAX_IMAGE_PROMPT
  ) {
    throw new HttpException(
      `Describe the image in up to ${MAX_IMAGE_PROMPT} characters.`,
      400
    );
  }
};

/** Writes server-sent events; the headers go with the first one. */
const eventSender = (res: Response) => (event: object) => {
  if (!res.headersSent) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
  }
  res.write(`data: ${JSON.stringify(event)}\n\n`);
};

/** What a person may read when a stream fails after it started. */
const midStreamMessage = (err: unknown): string => {
  if (isAiOutage(err)) return AI_UNAVAILABLE;
  // Our own refusals and "the image generator returned nothing" are written
  // for people; anything else stays out of the browser.
  if (err instanceof HttpException) {
    const status = err.getStatus();
    if (status < 500 || status === 502) return err.message;
  }
  return '';
};

@ApiTags('Media')
@Controller('/media')
export class MediaController {
  private storage = UploadFactory.createStorage();
  constructor(
    private _mediaService: MediaService,
    private _subscriptionService: SubscriptionService,
    private _captionsService: CaptionsService,
    private _montage: VideoMontageService
  ) {}

  @Delete('/:id')
  deleteMedia(@GetOrgFromRequest() org: Organization, @Param('id') id: string) {
    return this._mediaService.deleteMedia(org.id, id);
  }

  @Post('/generate-video')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 10 } })
  @UseGuards(AccountAgeGuard)
  generateVideo(
    @GetOrgFromRequest() org: Organization,
    @Body() body: VideoDto
  ) {
    return this._mediaService.generateVideo(org, body);
  }

  // Starts a clip and answers at once ({ status: 'pending' } or, for the same
  // request made in the last minutes, { status: 'done', media }); the server
  // makes it, saves it to the library and tells the organisation.
  @Post('/generate-video/start')
  @HttpCode(200)
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 10 } })
  @UseGuards(AccountAgeGuard)
  startVideo(@GetOrgFromRequest() org: Organization, @Body() body: VideoDto) {
    return this._mediaService.startVideo(org, body);
  }

  // Read-only: where a clip asked for with this body stands. The composer
  // asks every few seconds after starting it; it never makes a clip or
  // spends a credit.
  @Post('/generate-video/result')
  @HttpCode(200)
  @Throttle({ default: { ttl: 300000, limit: 120 } })
  generateVideoResult(
    @GetOrgFromRequest() org: Organization,
    @Body() body: VideoDto
  ) {
    return this._mediaService.videoResult(org, body);
  }

  // Puts one video together from clips of the library (order, a part of
  // each, a line of text, an end card) and answers at once; the server
  // encodes it, saves it to the library and tells the organisation. The
  // assistant's assembleVideoTool starts the same job.
  @Post('/video-montage/start')
  @HttpCode(200)
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  @UseGuards(AccountAgeGuard)
  startVideoMontage(
    @GetOrgFromRequest() org: Organization,
    @Body() body: MontageRequest
  ) {
    return this._montage.start(org.id, {
      clips: body?.clips,
      output: body?.output,
      fit: body?.fit,
      endCard: body?.endCard,
    });
  }

  // Read-only: where a video started above stands.
  @Post('/video-montage/result')
  @HttpCode(200)
  @Throttle({ default: { ttl: 300000, limit: 120 } })
  videoMontageResult(
    @GetOrgFromRequest() org: Organization,
    @Body() body: { id: string }
  ) {
    return this._montage.result(org.id, String(body?.id ?? ''));
  }

  @Post('/generate-image')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  @UseGuards(AccountAgeGuard)
  async generateImage(
    @GetOrgFromRequest() org: Organization,
    @Req() req: Request,
    @Body('prompt') prompt: string,
    isPicturePrompt = false
  ) {
    requireBoundedPrompt(prompt);
    const total = await this._subscriptionService.checkCredits(org);
    if (process.env.STRIPE_PUBLISHABLE_KEY && total.credits <= 0) {
      throw noImageCredits(org);
    }

    // generateImage generates AND uploads, returning the stored CDN URL.
    // Callers use `output` directly as the image src, so return the URL as-is. (The old code prefixed it with `data:image/png;base64,`,
    // yielding `data:image/png;base64,https://cdn.../x.png` — a broken src that
    // failed getImageSize/insert while still charging a credit. Same class as
    // the #108 fix on /generate-image-with-prompt.)
    const output = await this._mediaService.generateImage(
      prompt,
      org,
      isPicturePrompt
    );
    if (!output) {
      throw new HttpException(NO_IMAGE_MESSAGE, 502);
    }
    return { output };
  }

  @Post('/generate-image-with-prompt')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  @UseGuards(AccountAgeGuard)
  async generateImageFromText(
    @GetOrgFromRequest() org: Organization,
    @Body('prompt') prompt: string
  ) {
    requireBoundedPrompt(prompt);
    const total = await this._subscriptionService.checkCredits(org);
    if (process.env.STRIPE_PUBLISHABLE_KEY && total.credits <= 0) {
      // `return false` here read as a 201 with a falsy body, so the composer
      // fell through to "Could not generate the image, please try again" -
      // telling someone who is out of credits the wrong thing. Same 402 the
      // design generator already throws.
      throw noImageCredits(org);
    }

    // mediaService.generateImage already generates AND uploads the image,
    // returning the stored path. Save it straight to the media library. (The
    // old code re-wrapped that path as a `data:image/png;base64,<path>` URL via
    // this.generateImage() and re-uploaded it → uploadSimple base64-decoded the
    // path → garbage → "Unsupported file type" → 500.) Returns { id, path }:
    // frontend onChange adds it to the post, saveFile records it in the library.
    const file = await this._mediaService.generateImage(prompt, org, true);
    if (!file) {
      throw new HttpException(NO_IMAGE_MESSAGE, 502);
    }

    return this._mediaService.saveFile(
      org.id,
      file.split('/').pop(),
      file,
      undefined,
      true
    );
  }

  @Post('/generate-post-design')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  @UseGuards(AccountAgeGuard)
  generatePostDesign(
    @GetOrgFromRequest() org: Organization,
    @Body() body: GeneratePostDesignDto
  ) {
    return this._mediaService.generatePostDesign(org, body);
  }

  @Post('/generate-carousel-design')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 15 } })
  @UseGuards(AccountAgeGuard)
  generateCarouselDesign(
    @GetOrgFromRequest() org: Organization,
    @Body() body: GeneratePostCarouselDto
  ) {
    return this._mediaService.generatePostCarousel(org, body);
  }

  // The same carousel, with its steps as server-sent events so Studio can show
  // how far it is: `{"step"}`, then `{"done","result"}`. Errors before the
  // first step (credits, storage) get the usual status; after it, `{"error"}`.
  @Post('/generate-carousel-design/stream')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 15 } })
  @UseGuards(AccountAgeGuard)
  async generateCarouselDesignStream(
    @GetOrgFromRequest() org: Organization,
    @Body() body: GeneratePostCarouselDto,
    @Res({ passthrough: false }) res: Response
  ) {
    const send = eventSender(res);
    try {
      const result = await this._mediaService.generatePostCarousel(org, body, (progress) =>
        send(progress)
      );
      send({ done: true, result });
    } catch (err) {
      if (!res.headersSent) throw err;
      Logger.error(
        `Carousel failed mid-stream: ${(err as Error)?.message}`,
        'MediaController'
      );
      send({ error: midStreamMessage(err) });
    }
    res.end();
  }

  @Put('/:id/canvas')
  @Throttle({ default: { ttl: 300000, limit: 60 } })
  saveCanvasJson(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: SaveCanvasJsonDto
  ) {
    return this._mediaService.saveCanvasJson(org.id, id, body.canvasJson);
  }

  @Put('/:id/template')
  @Throttle({ default: { ttl: 300000, limit: 60 } })
  setTemplateFlag(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: { isTemplate: boolean }
  ) {
    return this._mediaService.setTemplateFlag(org.id, id, !!body.isTemplate);
  }

  // Literal GET paths (e.g. /pixabay-videos) MUST come BEFORE the
  // parameterized `@Get('/:id')` — otherwise NestJS matches them as an id and
  // they silently return "media not found" (empty body → Stock search failed).
  // Declared below /:id until 2026-10-01, so it never ran: every composer open
  // got /:id's empty answer instead of the options.
  // How much of the plan's media storage the library uses (Media page, app).
  @Get('/storage')
  storageQuota(@GetOrgFromRequest() org: Organization) {
    return this._mediaService.storageQuota(org.id);
  }

  @Get('/video-options')
  getVideos() {
    return this._mediaService.getVideoOptions();
  }

  @Get('/my-templates')
  getMyTemplates(@GetOrgFromRequest() org: Organization) {
    return this._mediaService.getTemplates(org.id);
  }

  @Get('/pixabay-videos')
  @Throttle({ default: { ttl: 300_000, limit: 60 } })
  async pixabayVideos(@Query('q') q: unknown, @Query('page') page: unknown) {
    const apiKey = process.env.PIXABAY_API_KEY;
    if (!apiKey) {
      return { hits: [], note: 'PIXABAY_API_KEY not configured' };
    }
    const safeQuery = queryString(q).slice(0, 100).trim().toLowerCase();
    const safePage = queryPage(page);
    // Pixabay license requires caching responses for 24h to avoid duplicate calls.
    const cacheKey = `pixabay:videos:${createHash('md5')
      .update(`${safeQuery}|${safePage}`)
      .digest('hex')}`;
    const cached = await ioRedis.get(cacheKey);
    if (cached) {
      return JSON.parse(cached);
    }
    const url = `https://pixabay.com/api/videos/?key=${apiKey}&q=${encodeURIComponent(
      safeQuery
    )}&page=${safePage}&per_page=20&safesearch=true`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new HttpException(`Pixabay error ${res.status}`, 502);
    }
    const remaining = Number(res.headers.get('x-ratelimit-remaining') ?? '999');
    const data = await res.json();
    // 24h cache per Pixabay TOS. Tighten when rate limit is nearly exhausted.
    const ttl = remaining < 5 ? 60 * 60 * 48 : 60 * 60 * 24;
    await ioRedis.set(cacheKey, JSON.stringify(data), 'EX', ttl);
    return data;
  }

  @Get('/pixabay-images')
  @Throttle({ default: { ttl: 300_000, limit: 60 } })
  async pixabayImages(@Query('q') q: unknown, @Query('page') page: unknown) {
    const apiKey = process.env.PIXABAY_API_KEY;
    if (!apiKey) {
      return { hits: [], note: 'PIXABAY_API_KEY not configured' };
    }
    const safeQuery = queryString(q).slice(0, 100).trim().toLowerCase();
    const safePage = queryPage(page);
    // Pixabay license requires caching responses for 24h to avoid duplicate calls.
    const cacheKey = `pixabay:images:${createHash('md5')
      .update(`${safeQuery}|${safePage}`)
      .digest('hex')}`;
    const cached = await ioRedis.get(cacheKey);
    if (cached) {
      return JSON.parse(cached);
    }
    const url = `https://pixabay.com/api/?key=${apiKey}&q=${encodeURIComponent(
      safeQuery
    )}&image_type=photo&page=${safePage}&per_page=24&safesearch=true`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new HttpException(`Pixabay error ${res.status}`, 502);
    }
    const remaining = Number(res.headers.get('x-ratelimit-remaining') ?? '999');
    const data = await res.json();
    // 24h cache per Pixabay TOS. Tighten when rate limit is nearly exhausted.
    const ttl = remaining < 5 ? 60 * 60 * 48 : 60 * 60 * 24;
    await ioRedis.set(cacheKey, JSON.stringify(data), 'EX', ttl);
    return data;
  }

  // Pexels, the second free stock library. Same 24 h cache and throttle as
  // Pixabay; Pexels allows 200 requests an hour on a free key.
  private async pexelsSearch(
    kind: 'images' | 'videos',
    q: unknown,
    page: unknown
  ) {
    const apiKey = process.env.PEXELS_API_KEY;
    if (!apiKey) {
      return { hits: [], note: 'PEXELS_API_KEY not configured' };
    }
    const safeQuery = queryString(q).slice(0, 100).trim().toLowerCase();
    if (!safeQuery) {
      return { hits: [] };
    }
    const safePage = queryPage(page);
    const cacheKey = `pexels:${kind}:${createHash('md5')
      .update(`${safeQuery}|${safePage}`)
      .digest('hex')}`;
    const cached = await ioRedis.get(cacheKey);
    if (cached) {
      return JSON.parse(cached);
    }
    const path = kind === 'images' ? '/v1/search' : '/videos/search';
    const res = await fetch(
      pexelsApiUrl(
        `${path}?query=${encodeURIComponent(
          safeQuery
        )}&page=${safePage}&per_page=${kind === 'images' ? 24 : 20}`
      ),
      {
        headers: { Authorization: apiKey },
        signal: AbortSignal.timeout(15_000),
      }
    );
    if (!res.ok) {
      throw new HttpException(`Pexels error ${res.status}`, 502);
    }
    const data = await res.json();
    const result = {
      hits: kind === 'images' ? pexelsPhotoHits(data) : pexelsVideoHits(data),
    };
    await ioRedis.set(cacheKey, JSON.stringify(result), 'EX', 60 * 60 * 24);
    return result;
  }

  // Which free stock libraries have a key on this server — the Studio shows
  // the Pexels switch only when it would find something.
  @Get('/stock-sources')
  stockSources() {
    return {
      pixabay: !!process.env.PIXABAY_API_KEY,
      pexels: !!process.env.PEXELS_API_KEY,
      unsplash: !!process.env.UNSPLASH_ACCESS_KEY,
    };
  }

  @Get('/unsplash-images')
  @Throttle({ default: { ttl: 300_000, limit: 60 } })
  async unsplashImages(@Query('q') q: unknown, @Query('page') page: unknown) {
    const key = process.env.UNSPLASH_ACCESS_KEY;
    if (!key) {
      return { hits: [], note: 'UNSPLASH_ACCESS_KEY not configured' };
    }
    const safeQuery = queryString(q).slice(0, 100).trim().toLowerCase();
    if (!safeQuery) {
      return { hits: [] };
    }
    const safePage = queryPage(page);
    // 50 requests an hour until Unsplash approves production: an hour of
    // cache keeps repeated searches off the limit.
    const cacheKey = `unsplash:images:${createHash('md5')
      .update(`${safeQuery}|${safePage}`)
      .digest('hex')}`;
    const cached = await ioRedis.get(cacheKey);
    if (cached) {
      return JSON.parse(cached);
    }
    const res = await fetch(
      unsplashApiUrl(
        `/search/photos?query=${encodeURIComponent(
          safeQuery
        )}&page=${safePage}&per_page=24&content_filter=high`
      ),
      {
        headers: { Authorization: `Client-ID ${key}`, 'Accept-Version': 'v1' },
        signal: AbortSignal.timeout(15_000),
      }
    );
    if (!res.ok) {
      throw new HttpException(`Unsplash error ${res.status}`, 502);
    }
    const result = { hits: unsplashPhotoHits(await res.json()) };
    await ioRedis.set(cacheKey, JSON.stringify(result), 'EX', 60 * 60);
    return result;
  }

  @Get('/pexels-images')
  @Throttle({ default: { ttl: 300_000, limit: 60 } })
  pexelsImages(@Query('q') q: unknown, @Query('page') page: unknown) {
    return this.pexelsSearch('images', q, page);
  }

  @Get('/pexels-videos')
  @Throttle({ default: { ttl: 300_000, limit: 60 } })
  pexelsVideos(@Query('q') q: unknown, @Query('page') page: unknown) {
    return this.pexelsSearch('videos', q, page);
  }

  @Get('/:id')
  async getMediaForEdit(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Query('path') path?: unknown
  ) {
    // Was 200 with an empty body for an unknown, foreign or deleted id.
    const media = await this._mediaService.getMediaForEdit(
      org.id,
      id,
      typeof path === 'string' ? path.replace(/\0/g, '') : undefined
    );
    if (!media) {
      throw new HttpException('Media not found', 404);
    }
    return media;
  }

  @Post('/:id/auto-caption')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 5 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  async autoCaption(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: { language?: string }
  ) {
    const media = await this._mediaService.getMediaForEdit(org.id, id);
    if (!media?.path) {
      throw new HttpException('Media not found', 404);
    }
    const srt = await this._captionsService.generateSrtFromVideoUrl(
      media.path,
      body.language,
      org.id
    );
    return { srt };
  }

  @Post('/:id/burn-captions')
  @Throttle({ default: { ttl: 300000, limit: 5 } })
  @UseGuards(AccountAgeGuard)
  async burnCaptions(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: { srt: string }
  ) {
    const media = await this._mediaService.getMediaForEdit(org.id, id);
    if (!media?.path) {
      throw new HttpException('Media not found', 404);
    }
    if (!body.srt?.trim()) {
      throw new HttpException('Empty SRT', 400);
    }
    const result = await this._captionsService.burnCaptionsIntoVideo(
      media.path,
      body.srt
    );
    return this._mediaService.saveFile(
      org.id,
      result.path.split('/').pop() ?? 'captioned.mp4',
      result.path
    );
  }

  @Post('/pixabay-videos/import')
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  async pixabayVideosImport(
    @GetOrgFromRequest() org: Organization,
    @Body() body: { url: string; sourceId?: number }
  ) {
    if (!body.url || !/^https:\/\/(cdn\.)?pixabay\.com\//.test(body.url)) {
      throw new HttpException('Invalid Pixabay video URL', 400);
    }
    // Pixabay TOS: store video on our server rather than hotlinking.
    return this._mediaService.importPixabayVideo(
      org.id,
      body.url,
      body.sourceId
    );
  }

  @Post('/pixabay-images/import')
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  async pixabayImagesImport(
    @GetOrgFromRequest() org: Organization,
    @Body() body: { url: string; sourceId?: number }
  ) {
    if (!body.url || !/^https:\/\/(cdn\.)?pixabay\.com\//.test(body.url)) {
      throw new HttpException('Invalid Pixabay image URL', 400);
    }
    // Pixabay TOS: store the image on our server rather than hotlinking.
    return this._mediaService.importPixabayImage(
      org.id,
      body.url,
      body.sourceId
    );
  }

  @Post('/pexels-images/import')
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  pexelsImagesImport(
    @GetOrgFromRequest() org: Organization,
    @Body() body: { url: string; sourceId?: number }
  ) {
    if (!isPexelsAssetUrl(body?.url)) {
      throw new HttpException('Invalid Pexels image URL', 400);
    }
    return this._mediaService.importStockAsset(
      org.id,
      body.url,
      'image',
      `pexels-${Number(body.sourceId) || 'unknown'}`
    );
  }

  @Post('/pexels-videos/import')
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  pexelsVideosImport(
    @GetOrgFromRequest() org: Organization,
    @Body() body: { url: string; sourceId?: number }
  ) {
    if (!isPexelsAssetUrl(body?.url)) {
      throw new HttpException('Invalid Pexels video URL', 400);
    }
    return this._mediaService.importStockAsset(
      org.id,
      body.url,
      'video',
      `pexels-${Number(body.sourceId) || 'unknown'}`
    );
  }

  @Post('/unsplash-images/import')
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  async unsplashImagesImport(
    @GetOrgFromRequest() org: Organization,
    @Body() body: { url: string; sourceId?: string; downloadLocation?: string }
  ) {
    const key = process.env.UNSPLASH_ACCESS_KEY;
    // Unsplash photo ids are letters, digits, "-" and "_".
    const id = String(body?.sourceId || '');
    if (!key || !isUnsplashAssetUrl(body?.url) || !/^[\w-]{1,40}$/.test(id)) {
      throw new HttpException('Invalid Unsplash photo', 400);
    }
    const media = await this._mediaService.importStockAsset(
      org.id,
      body.url,
      'image',
      `unsplash-${id}`
    );
    // Unsplash's terms: report the download. The address is built from the
    // id, never taken from the request (CodeQL), and a failed report must not
    // undo the import the customer just made.
    const headers = { Authorization: `Client-ID ${key}`, 'Accept-Version': 'v1' };
    await fetch(unsplashApiUrl(`/photos/${encodeURIComponent(id)}/download`), {
      headers,
      signal: AbortSignal.timeout(10_000),
    }).catch((): undefined => undefined);
    // And credit the photographer in the post text (the composer adds it):
    // the name and handle as Unsplash has them. Without it the photo stays
    // usable; the credit is simply not added.
    const photo = await fetch(unsplashApiUrl(`/photos/${encodeURIComponent(id)}`), {
      headers,
      signal: AbortSignal.timeout(10_000),
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch((): null => null);
    const credit = unsplashCredit(photo);
    if (credit) {
      await this._mediaService.setCredit(org.id, media.id, credit);
    }
    return { ...media, credit: credit || null };
  }

  @Post('/refine-design')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  refineDesign(
    @GetOrgFromRequest() org: Organization,
    @Body() body: RefineDesignDto
  ) {
    return this._mediaService.refineDesign(org, body);
  }

  // Photo retouch: one photo per request so a batch of ten shows progress
  // and no request runs for twenty seconds. Unmetered like refine-design,
  // throttled a little wider because a batch is ten calls.
  @Post('/:id/retouch')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 60 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  retouch(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: RetouchDto
  ) {
    return this._mediaService.retouch(org, id, body.level);
  }

  @Post('/brand-voice-check')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  brandVoiceCheck(
    @GetOrgFromRequest() org: Organization,
    @Body() body: BrandVoiceCheckDto
  ) {
    return this._mediaService.checkBrandVoice(org, body);
  }

  @Post('/:id/alt-text')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  generateAltText(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: AltTextDto = {}
  ) {
    return this._mediaService.generateAltText(org, id, body ?? {});
  }

  @Post('/suggest-hashtags')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  suggestHashtags(
    @GetOrgFromRequest() org: Organization,
    @Body() body: SuggestHashtagsDto
  ) {
    return this._mediaService.suggestHashtags(org, body);
  }

  @Post('/ai-edit')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  aiEdit(@GetOrgFromRequest() org: Organization, @Body() body: AiEditTextDto) {
    return this._mediaService.aiEditText(org, body);
  }

  // The same rewrite, streamed as server-sent events, so the ribbon shows the
  // text while it is written: `{"text"}` as it grows, then `{"done","text"}`.
  // Before the first event the usual filters answer (503 when AI is down);
  // after it the status is sent, so a failure is an `{"error"}` event.
  @Post('/ai-edit/stream')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  async aiEditStream(
    @GetOrgFromRequest() org: Organization,
    @Body() body: AiEditTextDto,
    @Res({ passthrough: false }) res: Response
  ) {
    const send = eventSender(res);
    try {
      const { text } = await this._mediaService.aiEditText(org, body, (partial) =>
        send({ text: partial })
      );
      send({ done: true, text });
    } catch (err) {
      if (!res.headersSent) throw err;
      Logger.error(
        `AI edit failed mid-stream: ${(err as Error)?.message}`,
        'MediaController'
      );
      send({ error: midStreamMessage(err) });
    }
    res.end();
  }

  // The chat in the composer. Same gates as the ribbon next to it; a
  // conversation is several calls, so the window is a little wider.
  @Post('/ai-chat')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 40 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  aiChat(@GetOrgFromRequest() org: Organization, @Body() body: AiChatDto) {
    return this._mediaService.aiChat(org, body);
  }

  @Post('/search-templates')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 60 } })
  searchTemplates(
    @GetOrgFromRequest() org: Organization,
    @Body() body: TemplateSearchDto
  ) {
    return this._mediaService.searchTemplates(body, org.id);
  }

  @Post('/:id/design-spec')
  @Throttle({ default: { ttl: 300000, limit: 60 } })
  saveDesignSpec(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: SaveDesignSpecDto
  ) {
    return this._mediaService.saveDesignSpec(
      org.id,
      id,
      body.spec as StudioSpec
    );
  }

  @Post('/upload-server')
  @Throttle({ default: { ttl: 300000, limit: 60 } })
  @UseGuards(UploadSlotsGuard)
  @UseInterceptors(FileInterceptor('file'))
  @UsePipes(new CustomFileValidationPipe())
  async uploadServer(
    @GetOrgFromRequest() org: Organization,
    @UploadedFile() file: Express.Multer.File
  ) {
    const originalName = file?.originalname || '';
    await this._mediaService.assertStorage(org.id, file?.size || 0);
    const uploadedFile = await this.storage.uploadFile(file);
    return this._mediaService.saveFile(
      org.id,
      uploadedFile.originalname,
      uploadedFile.path,
      originalName,
      false,
      file?.size
    );
  }

  @Post('/save-media')
  @Throttle({ default: { ttl: 300000, limit: 60 } })
  async saveMedia(
    @GetOrgFromRequest() org: Organization,
    @Req() req: Request,
    @Body('name') name: string,
    @Body('originalName') originalName: string
  ) {
    if (!name) {
      return false;
    }
    // The name becomes the file's path under the bucket URL, so it must be one
    // plain file name as Transloadit returns it: "../../evil.html" was stored
    // as a media path.
    if (!isSafeStoredName(name)) {
      throw new HttpException('Invalid file name', 400);
    }
    // Only an upload through the bucket (Transloadit) gives a name to save;
    // without the bucket the stored path was "undefined/<name>" (upstream
    // 12db9bd2f).
    if (!process.env.CLOUDFLARE_BUCKET_URL) {
      throw new HttpException('Invalid file name', 400);
    }
    return this._mediaService.saveFile(
      org.id,
      name,
      process.env.CLOUDFLARE_BUCKET_URL + '/' + name,
      originalName || undefined
    );
  }

  @Post('/information')
  saveMediaInformation(
    @GetOrgFromRequest() org: Organization,
    @Body() body: SaveMediaInformationDto
  ) {
    return this._mediaService.saveMediaInformation(org.id, body);
  }

  @Post('/upload-simple')
  @Throttle({ default: { ttl: 300000, limit: 60 } })
  @UseGuards(UploadSlotsGuard)
  @UseInterceptors(FileInterceptor('file'))
  @UsePipes(new CustomFileValidationPipe())
  async uploadSimple(
    @GetOrgFromRequest() org: Organization,
    @UploadedFile('file') file: Express.Multer.File,
    @Body('preventSave') preventSave: string = 'false',
    // Studio exports come through here, and only the canvas knows whether an
    // image model drew any of it. A client can only ever make its
    // own upload carry the AI label, never take it off something we generated.
    @Body('aiGenerated') aiGenerated: string = 'false',
    // The photographer credits of the Unsplash photos in a Studio design.
    @Body('credit') creditField?: string
  ) {
    // No file field at all reached `file.originalname` as a 500.
    if (!file) {
      throw new BadRequestException('No file was sent');
    }
    const originalName = file.originalname;
    // preventSave stores a video's thumbnail with no library row. It must
    // stay a thumbnail: an image, within the plan's storage like any upload.
    if (preventSave === 'true' && !file.mimetype?.startsWith('image/')) {
      throw new BadRequestException('A thumbnail must be an image');
    }
    await this._mediaService.assertStorage(org.id, file.size);
    const getFile = await this.storage.uploadFile(file);

    if (preventSave === 'true') {
      const { path } = getFile;
      return { path };
    }

    const saved = await this._mediaService.saveFile(
      org.id,
      getFile.originalname,
      getFile.path,
      originalName,
      aiGenerated === 'true',
      file.size
    );
    const credit = creditLinesFromClient(creditField);
    if (!credit) return saved;
    await this._mediaService.setCredit(org.id, saved.id, credit);
    return { ...saved, credit };
  }

  // Studio's Remove background. Before /:endpoint, which takes any one-segment
  // path. Unmetered like retouch (kie.ai charges $0.005 a cut-out, recorded to
  // AiUsage), throttled per organisation like retouch.
  @Post('/remove-background')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 60 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  @UseInterceptors(FileInterceptor('file'))
  removeBackground(
    @GetOrgFromRequest() org: Organization,
    @UploadedFile('file') file: Express.Multer.File
  ) {
    return this._mediaService.removeBackground(org, file);
  }

  @Post('/:endpoint')
  @Throttle({ default: { ttl: 300_000, limit: 600 } })
  async uploadFile(
    @GetOrgFromRequest() org: Organization,
    @Req() req: Request,
    @Res() res: Response,
    @Param('endpoint') endpoint: string
  ) {
    const handle = () =>
      process.env.STORAGE_PROVIDER === 's3'
        ? handleS3Upload(endpoint, req, res)
        : handleR2Upload(endpoint, req, res);

    // The upload belongs to the organisation that started it:
    // the first call records it, every later call must come from it.
    if (endpoint === 'create-multipart-upload') {
      // The declared size is the client's word; the real one is checked again
      // when the parts are put together.
      await this._mediaService.assertStorage(
        org.id,
        Number(req.body?.file?.size) || 0
      );
      let created: any;
      const send = res.json.bind(res);
      res.json = ((body: any) => {
        created = body;
        return res;
      }) as typeof res.json;
      await handle();
      res.json = send;
      if (created?.uploadId && created?.key) {
        await recordUploadOwner(
          org.id,
          created.uploadId,
          created.key,
          Number(req.body?.file?.size) || 0
        );
      }
      return res.json(created);
    }
    const pair = uploadPairOf(endpoint, req.body);
    if (!(await ownsUpload(org.id, pair.uploadId, pair.key))) {
      return res.status(404).json({ message: 'Upload not found' });
    }
    // Every part is signed for its exact size, within the declared file.
    if (endpoint === 'sign-part' || endpoint === 'prepare-upload-parts') {
      const parts =
        endpoint === 'sign-part'
          ? [{ number: req.body?.partNumber, size: req.body?.size }]
          : Array.isArray(req.body?.partData?.parts)
          ? req.body.partData.parts
          : [];
      if (!parts.length) {
        return res.status(400).json({ message: 'No part to sign' });
      }
      for (const part of parts) {
        if (!(await reservePart(pair.uploadId, part?.number, part?.size))) {
          return res
            .status(400)
            .json({ message: 'The part does not fit in the declared file size.' });
        }
      }
    }

    const upload = await handle();
    if (endpoint !== 'complete-multipart-upload') {
      return upload;
    }
    // complete-multipart-upload already wrote a response (e.g. a 400 when the
    // uploaded bytes failed the magic-byte check) — nothing left to save. The
    // owner stays: a failed completion is retried.
    if (res.headersSent) {
      return;
    }
    await forgetUpload(pair.uploadId);

    // @ts-ignore
    const name = upload.Location.split('/').pop();
    const originalName = req.body?.file?.name;
    // Set by the uploader from the assembled object; a provider that does not
    // say is asked through the storage, so the file is never counted as 0.
    const size =
      // @ts-ignore
      Number(upload.size) || (await this._mediaService.storedSize(upload.Location));

    try {
      await this._mediaService.assertStorage(org.id, size);
    } catch (e) {
      // @ts-ignore
      await this.storage.removeFile(upload.Location).catch(() => undefined);
      throw e;
    }

    const saveFile = await this._mediaService.saveFile(
      org.id,
      name,
      // @ts-ignore
      upload.Location,
      originalName || undefined,
      false,
      size
    );

    res.status(200).json({ ...upload, saved: saveFile });
  }

  @Get('/')
  getMedia(
    @GetOrgFromRequest() org: Organization,
    @Query('page') page: unknown,
    @Query('search') search?: unknown,
    @Query('type') type?: unknown
  ) {
    const asked = queryString(type);
    return this._mediaService.getMedia(
      org.id,
      queryPage(page),
      queryString(search) || undefined,
      asked === 'video' || asked === 'image' ? asked : undefined
    );
  }

  @Post('/video/function')
  @Throttle({ default: { ttl: 300000, limit: 30 } })
  @UseGuards(AccountAgeGuard)
  videoFunction(
    @GetOrgFromRequest() org: Organization,
    @Body() body: VideoFunctionDto
  ) {
    return this._mediaService.videoFunction(
      body.identifier,
      body.functionName,
      body.params
    );
  }

  @Get('/generate-video/:type/allowed')
  generateVideoAllowed(
    @GetOrgFromRequest() org: Organization,
    @Param('type') type: string
  ) {
    return this._mediaService.generateVideoAllowed(org, type);
  }
}
