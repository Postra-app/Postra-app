import { ogImageOf } from '@gitroom/nestjs-libraries/database/prisma/autopost/og.image';
import { AiUsageCallbackHandler } from '@gitroom/nestjs-libraries/services/ai-usage.langchain';
import {
  UNTRUSTED_SOURCE_RULE,
  wrapUntrusted,
} from '@gitroom/nestjs-libraries/openai/untrusted-source';
import { HttpException, Injectable } from '@nestjs/common';
import { fetch } from 'undici';
import { readResponseCapped } from '@gitroom/nestjs-libraries/media/fetch.media.buffer';
import { ARTICLE_MAX_BYTES } from '@gitroom/nestjs-libraries/media/article.reader';
import { ssrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { isSafePublicHttpsUrl } from '@gitroom/nestjs-libraries/dtos/webhooks/webhook.url.validator';
import { AutopostRepository } from '@gitroom/nestjs-libraries/database/prisma/autopost/autopost.repository';
import { AutopostDto } from '@gitroom/nestjs-libraries/dtos/autopost/autopost.dto';
import dayjs from 'dayjs';
import { END, START, StateGraph } from '@langchain/langgraph';
import { AutoPost, Integration } from '@prisma/client';
import { BaseMessage } from '@langchain/core/messages';
import striptags from 'striptags';
import { ChatOpenAI } from '@langchain/openai';
import { JSDOM } from 'jsdom';
import { z } from 'zod';
import { ChatPromptTemplate } from '@langchain/core/prompts';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import Parser from 'rss-parser';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { OpenaiService } from '@gitroom/nestjs-libraries/openai/openai.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import { BrandKitService } from '@gitroom/nestjs-libraries/database/prisma/brand-kit/brand-kit.service';
import { buildBrandContext } from '@gitroom/nestjs-libraries/openai/brand-prompt';
import { deepWithoutLongDashes } from '@gitroom/helpers/utils/long.dashes';
import { languageRule } from '@gitroom/nestjs-libraries/openai/language-rule';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { toInstagramSafeAspect } from '@gitroom/nestjs-libraries/integrations/social/instagram.aspect';
import { TemporalService } from 'nestjs-temporal-core';
import { createHash } from 'crypto';
import { LINKEDIN_PAGES_LIMITS_MESSAGE } from '@gitroom/nestjs-libraries/integrations/linkedin-pages.limits';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { TypedSearchAttributes } from '@temporalio/common';
import {
  organizationId,
} from '@gitroom/nestjs-libraries/temporal/temporal.search.attribute';
import { aiModel } from '@gitroom/nestjs-libraries/openai/models';
const parser = new Parser();

interface PlatformContent {
  linkedin: string;
  twitter: string;
  instagram: string;
  facebook: string;
  generic: string;
}

interface WorkflowChannelsState {
  messages: BaseMessage[];
  integrations: Integration[];
  body: AutoPost;
  description: string;
  platformContent?: PlatformContent;
  image: string;
  // Why the post is going out without a picture, when the user asked for one.
  // 'credits' is the case worth telling them about — nothing they did is wrong
  // and nothing will fix itself until the cycle rolls over or the plan changes.
  imageSkipped?: 'credits' | 'failed';
  id: string;
  load: {
    date: string;
    url: string;
    description: string;
  };
  /** Brand Kit rendered once per item — voice for the copy, palette for the picture. */
  brandVoice?: string;
  brandVisual?: string;
  /**
   * Set once a LinkedIn Page of the feed refused an earlier article of this
   * run for its daily limit: later articles still go to the other channels,
   * but the cursor stays on the article the Page is missing.
   */
  holdCursor?: boolean;
}

/** A LinkedIn Page's refusal for its daily limit, with the channels it names. */
type LinkedinLimitRefusal = Error & { refusedChannels?: string[] };

const model = new ChatOpenAI({
  apiKey: process.env.OPENAI_API_KEY || 'sk-proj-',
  // gpt-4.1-mini: ~5x cheaper than gpt-4.1 with negligible quality drop for
  // short social captions generated from an article (no complex reasoning).
  model: aiModel('textLight'),
  temperature: 0.7,
  // A hung OpenAI call otherwise pins the Temporal activity until its
  // startToClose timeout (same 90s/2-retries budget as OpenaiService).
  timeout: 90000,
  maxRetries: 2,
});

// Reuse the same storage backend as the rest of the app (local / cloudflare / s3).
const storage = UploadFactory.createStorage();

const generatePlatformContent = z.object({
  linkedin: z
    .string()
    .describe('LinkedIn post: professional tone, 150-200 words, line breaks between paragraphs, end with engaging question'),
  twitter: z
    .string()
    .describe('X/Twitter post: max 250 chars, punchy hook, include 1-2 hashtags at end'),
  instagram: z
    .string()
    .describe('Instagram caption: scroll-stopping first line, 2-3 paragraphs, CTA, then 5 relevant hashtags after line break'),
  facebook: z
    .string()
    .describe('Facebook post: casual friendly tone, 2-3 sentences, CTA to read full article'),
  generic: z
    .string()
    .describe('Generic social post: engaging, 1-2 sentences, universal'),
});

const dallePrompt = z.object({
  generatedTextToBeSentToDallE: z
    .string()
    .describe('Generated prompt from description to be sent to DallE'),
});

const FEED_MAX_BYTES = 10 * 1024 * 1024;

@Injectable()
export class AutopostService {
  constructor(
    private _autopostsRepository: AutopostRepository,
    private _temporalService: TemporalService,
    private _integrationService: IntegrationService,
    private _postsService: PostsService,
    private _notificationService: NotificationService,
    private _openaiService: OpenaiService,
    private _subscriptionService: SubscriptionService,
    private _brandKitService: BrandKitService
  ) {}

  // AutoPost publishes unattended, so it is the surface where an off-brand
  // voice or a stock-looking picture goes out without anyone reading it first.
  // One read per feed item, at the top of the graph.
  async loadBrand(state: WorkflowChannelsState) {
    const kit = await this._brandKitService.getNormalized(
      state.body.organizationId
    );
    return {
      ...state,
      brandVoice: buildBrandContext(kit, { voice: true }),
      brandVisual: buildBrandContext(kit, { palette: true }),
    };
  }

  // Autopost produces text + (optional) image. Skip platforms that can't accept
  // that shape so we never schedule a post doomed to fail at publish time.
  static readonly VIDEO_ONLY_PROVIDERS = new Set(['tiktok', 'youtube']);
  static readonly IMAGE_REQUIRED_PROVIDERS = new Set([
    'instagram',
    'instagram-standalone',
    'pinterest',
  ]);

  // Cap items processed per hourly run so a feed that publishes a burst (or a
  // first sync without syncLast) can't flood every connected channel at once.
  static readonly MAX_ITEMS_PER_RUN = 5;

  async stopAll(org: string) {
    const getAll = (await this.getAutoposts(org)).filter((f) => f.active);
    for (const autopost of getAll) {
      await this.changeActive(org, autopost.id, false);
    }
  }

  getAutoposts(orgId: string) {
    return this._autopostsRepository.getAutoposts(orgId);
  }

  getTotal(orgId: string) {
    return this._autopostsRepository.getTotal(orgId);
  }

  async createAutopost(orgId: string, body: AutopostDto, id?: string) {
    const data = await this._autopostsRepository.createAutopost(
      orgId,
      body,
      id
    );

    await this.processCron(body.active, orgId, data.id);

    return data;
  }

  async changeActive(orgId: string, id: string, active: boolean) {
    const data = await this._autopostsRepository.changeActive(
      orgId,
      id,
      active
    );
    await this.processCron(active, orgId, id);
    return data;
  }

  async processCron(active: boolean, orgId: string, id: string) {
    if (active) {
      // USE_EXISTING: an edit or a repeated toggle keeps the running feed
      // (each run reads the autopost afresh, so edits apply on the next one).
      // TERMINATE_EXISTING killed a run mid-activity and started a new one at
      // once with the old last URL, so an article being posted could go out
      // twice (upstream d883bfa1). Not throwing on an existing id also keeps
      // the throw from falling through to terminateWorkflow below.
      try {
        return await this._temporalService.client
          .getRawClient()
          ?.workflow.start('autoPostWorkflow', {
            workflowId: `autopost-${id}`,
            taskQueue: 'main',
            workflowIdConflictPolicy: 'USE_EXISTING',
            args: [{ id, immediately: true }],
            typedSearchAttributes: new TypedSearchAttributes([
              {
                key: organizationId,
                value: orgId,
              },
            ]),
          });
      } catch (err) {
        return false;
      }
    }

    try {
      return await this._temporalService.terminateWorkflow(`autopost-${id}`);
    } catch (err) {
      return false;
    }
  }

  async deleteAutopost(orgId: string, id: string) {
    const data = await this._autopostsRepository.deleteAutopost(orgId, id);
    await this.processCron(false, orgId, id);
    return data;
  }

  // rss-parser's parseURL uses its own HTTP client that re-resolves DNS and
  // follows redirects, so the isSafePublicHttpsUrl pre-check can be defeated by
  // a redirect to an internal host or a DNS-rebind. Fetch the body ourselves
  // through the SSRF-pinned dispatcher (no redirects, timeout) and parse the
  // string, matching the guarantees of the other autopost fetches.
  private async fetchFeed(url: string) {
    const res = await fetch(url, {
      dispatcher: ssrfSafeDispatcher,
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: { accept: 'application/rss+xml, application/xml, text/xml, */*' },
    });
    // Read with a ceiling: `res.text()` buffered whatever the server sent,
    // and a feed URL is anything a signed-in user types. Real feeds
    // are kilobytes to a few megabytes.
    const body = (await readResponseCapped(res as any, FEED_MAX_BYTES)).toString('utf8');
    return parser.parseString(body);
  }

  async loadXML(url: string) {
    try {
      if (!(await isSafePublicHttpsUrl(url))) {
        return { success: false };
      }
      const { items } = await this.fetchFeed(url);
      if (!items?.length) {
        return { success: false };
      }

      // Most feeds carry pubDate → pick the newest by date. Feeds without any
      // valid pubDate are virtually always newest-first, so fall back to items[0]
      // instead of the 100-years-ago seed (which has no link → garbage post).
      const hasDates = items.some(
        (i: any) => i.pubDate && dayjs(i.pubDate).isValid()
      );
      const findLast = hasDates
        ? items.reduce(
            (all: any, current: any) =>
              dayjs(current.pubDate).isAfter(all.pubDate) ? current : all,
            { pubDate: dayjs().subtract(100, 'years') }
          )
        : items[0];

      if (!findLast?.link) {
        return { success: false };
      }

      return {
        success: true,
        date: findLast.pubDate,
        url: findLast.link,
        description: striptags(
          findLast?.['content:encoded'] ||
            findLast?.content ||
            findLast?.description ||
            ''
        )
          .replace(/\n/g, ' ')
          .trim(),
      };
    } catch (err) {
      /** sent **/
    }

    return { success: false };
  }

  private itemToLoad(item: any) {
    return {
      date: item.pubDate,
      url: item.link,
      description: striptags(
        item?.['content:encoded'] || item?.content || item?.description || ''
      )
        .replace(/\n/g, ' ')
        .trim(),
    };
  }

  // Return loads for every feed item newer than lastUrl, oldest-first and
  // capped, so a burst of new articles isn't collapsed into a single post.
  // If lastUrl rolled off the feed we only take the newest item (never the
  // whole backlog).
  async loadNewLoads(
    url: string,
    lastUrl: string,
    max = AutopostService.MAX_ITEMS_PER_RUN
  ) {
    try {
      if (!(await isSafePublicHttpsUrl(url))) {
        return [];
      }
      const { items } = await this.fetchFeed(url);
      const valid = (items || []).filter((i: any) => i?.link);
      if (!valid.length) {
        return [];
      }

      const hasDates = valid.some(
        (i: any) => i.pubDate && dayjs(i.pubDate).isValid()
      );
      const ordered = hasDates
        ? [...valid].sort(
            (a: any, b: any) =>
              dayjs(b.pubDate).valueOf() - dayjs(a.pubDate).valueOf()
          )
        : valid;

      const idx = ordered.findIndex((i: any) => i.link === lastUrl);
      const fresh = idx === -1 ? ordered.slice(0, 1) : ordered.slice(0, idx);

      // `fresh` is newest-first. The oldest `max` go now and the cursor moves
      // to the last of them; taking the newest lost the older ones for good,
      // the cursor having already passed them.
      return fresh
        .slice(-max)
        .reverse()
        .map((i: any) => this.itemToLoad(i));
    } catch (err) {
      return [];
    }
  }

  // A feed that cannot post an article (no image for Instagram, credits used
  // up) tries again every hour, and said so every hour: up to 24 identical
  // notices a day until the billing cycle turned. One a day per article.
  static readonly FAILURE_NOTICE_SECONDS = 24 * 60 * 60;

  private async failureAlreadyNotified(
    getPost: AutoPost,
    url: string,
    prefix = 'autopost-failed',
    seconds = AutopostService.FAILURE_NOTICE_SECONDS
  ) {
    try {
      const key = `${prefix}:${getPost.id}:${createHash('sha256')
        .update(url)
        .digest('hex')
        .slice(0, 32)}`;
      return (
        (await ioRedis.set(
          key,
          '1',
          'EX',
          seconds,
          'NX'
        )) !== 'OK'
      );
    } catch {
      // Redis away: a repeated notice is better than none.
      return false;
    }
  }

  // A LinkedIn Page in early access takes one post a day. When the Page has
  // already posted that day the feed is not broken: the article waits and the
  // hourly run posts it on the first free day. "Autopost failed" read as a lost
  // post, so the customer gets this instead, by email too, once per article.
  static readonly LINKEDIN_LIMIT_NOTICE_SECONDS = 7 * 24 * 60 * 60;

  private async notifyLinkedinPageLimit(getPost: AutoPost, url: string) {
    if (
      await this.failureAlreadyNotified(
        getPost,
        url,
        'autopost-linkedin-limit',
        AutopostService.LINKEDIN_LIMIT_NOTICE_SECONDS
      )
    ) {
      return;
    }
    await this._notificationService.inAppNotification(
      getPost.organizationId,
      'Auto-post waiting: LinkedIn Page daily limit',
      `Autopost "${getPost.title}" has not posted the latest item from ${getPost.url} yet. ` +
        'LinkedIn Pages are in early access and each Page can publish one post a day, ' +
        'and your Page already has a post on that day. Nothing is lost: Postra tries again ' +
        'every hour and posts the item on the first day the Page has no other post.',
      true,
      false,
      'info'
    );
  }

  private async notifyFailure(getPost: AutoPost, err: any, url = '') {
    try {
      if (err?.message === LINKEDIN_PAGES_LIMITS_MESSAGE) {
        await this.notifyLinkedinPageLimit(getPost, url);
        return;
      }
      if (await this.failureAlreadyNotified(getPost, url)) {
        return;
      }
      await this._notificationService.inAppNotification(
        getPost.organizationId,
        'Autopost failed',
        `Autopost "${getPost.title}" could not publish the latest item from ${
          getPost.url
        }: ${String(err?.message || err)}`,
        false,
        false,
        'fail'
      );
    } catch (e) {
      /** never let a failed notification mask the original error path **/
    }
  }

  static state = () =>
    new StateGraph<WorkflowChannelsState>({
      channels: {
        messages: {
          reducer: (currentState, updateValue) =>
            currentState.concat(updateValue),
          default: (): any[] => [],
        },
        body: null,
        description: null,
        platformContent: null,
        load: null,
        image: null,
        imageSkipped: null,
        integrations: null,
        id: null,
        brandVoice: null,
        brandVisual: null,
        holdCursor: null,
      },
    });

  async loadUrl(url: string) {
    try {
      // Feed-item links are attacker-controllable (hostile/compromised RSS
      // feed) — pin DNS and refuse private ranges, and never hang the workflow.
      if (!(await isSafePublicHttpsUrl(url))) {
        return '';
      }
      // Read with a ceiling, like the feed itself: a link in a feed is
      // whatever the feed's author put there.
      const loadDom = new JSDOM(
        (
          await readResponseCapped(
            (await fetch(url, {
              dispatcher: ssrfSafeDispatcher,
              signal: AbortSignal.timeout(10000),
            })) as any,
            ARTICLE_MAX_BYTES
          )
        ).toString('utf8')
      );
      loadDom.window.document
        .querySelectorAll('script')
        .forEach((s) => s.remove());
      loadDom.window.document
        .querySelectorAll('style')
        .forEach((s) => s.remove());
      // remove all html, script and styles
      return striptags(loadDom.window.document.body.innerHTML);
    } catch (err) {
      return '';
    }
  }

  async generateDescription(state: WorkflowChannelsState) {
    if (!state.body.generateContent) {
      return {
        ...state,
        description: state.body.content,
      };
    }

    const description =
      state.load.description || (await this.loadUrl(state.load.url));
    if (!description) {
      return {
        ...state,
        description: '',
      };
    }

    // The per-autopost tone wins when the user set one; otherwise the org's
    // Brand Kit speaks, and only with neither do we fall back to a default.
    // Interpolated into a LangChain template, where `{x}` is a variable: a
    // tone like "Friendly {company}" failed every run of the feed.
    const braces = (text: string) => text.replace(/[{}]/g, (b) => b + b);
    const toneInstruction = state.body.tone
      ? `- Tone of voice: ${braces(state.body.tone)}`
      : state.brandVoice
      ? `- ${braces(state.brandVoice)}`
      : '- Tone: professional but approachable';

    // Extra brand/topic context from the user (e.g. "fitness brand, add one
    // actionable gym tip"). Layered ON TOP of the per-platform rules — it must
    // not override the hard platform constraints (language, length limits,
    // hashtag counts). Passed as a template variable (not string-interpolated)
    // so any { } the user types stays literal and never breaks the f-string.
    const extraInstructions = state.body.customInstructions?.trim()
      ? `Additional context from the user - weave it in where relevant, but ALWAYS keep the per-platform rules above (language, length limits, hashtag counts):\n        ${state.body.customInstructions.trim()}`
      : '';

    const structuredOutput = model.withStructuredOutput(generatePlatformContent);
    const platformContent = await ChatPromptTemplate.fromTemplate(
      `
        You are a social media assistant. Based on the article, generate posts tailored to each platform.

        ${UNTRUSTED_SOURCE_RULE}

        Rules:
        - {language}
        ${toneInstruction}
        - LinkedIn: professional tone, 150-200 words, short paragraphs with line breaks (\\n\\n), end with an engaging question
        - X/Twitter: max 250 characters, punchy hook, 1-2 hashtags at the end
        - Instagram: scroll-stopping first line, 2-3 value paragraphs, CTA, then \\n\\n and 5 hashtags
        - Facebook: casual friendly tone, 2-3 sentences, CTA to read the article
        - Generic: universal, 1-2 sentences, engaging
        - Use emoji where they fit
        - Do NOT add a link to the article - the link is appended automatically
        {extraInstructions}

        Article:
        {content}
      `
    )
      .pipe(structuredOutput)
      .invoke({
        // The article is scraped from someone else's site: it goes in as
        // marked data, not as more of the prompt.
        content: wrapUntrusted('article', description),
        extraInstructions,
        language: languageRule({ scope: 'the posts', follow: 'the article' }),
      });

    // No long dashes in posts customers publish.
    const clean = deepWithoutLongDashes(platformContent);
    return {
      ...state,
      description: clean.generic,
      platformContent: clean,
    };
  }

  private async extractOgImage(url: string): Promise<string | null> {
    try {
      if (!(await isSafePublicHttpsUrl(url))) return null;
      const response = await fetch(url, {
        dispatcher: ssrfSafeDispatcher,
        headers: { 'User-Agent': 'PostraBot/1.0' },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return null;
      const html = (
        await readResponseCapped(response as any, ARTICLE_MAX_BYTES)
      ).toString('utf8');
      return ogImageOf(html);
    } catch {
      return null;
    }
  }

  async generatePicture(state: WorkflowChannelsState) {
    const ogImage = await this.extractOgImage(state.load.url);
    if (ogImage) {
      return { ...state, image: await this.persistImage(ogImage) };
    }

    const structuredOutput = model.withStructuredOutput(dallePrompt);
    const { generatedTextToBeSentToDallE } =
      await ChatPromptTemplate.fromTemplate(
        `
        You generate a DALL-E prompt for a social media post image.
        
        Rules:
        - Style: professional editorial photography, shot on Canon EOS R5, natural lighting
        - NO text, watermarks, logos, or UI elements in the image
        - NO obvious AI artifacts (extra fingers, distorted faces, floating objects)
        - Prefer: clean compositions, shallow depth of field, muted corporate color palette
        - If topic is abstract (software, data, AI) - use metaphorical real-world objects (desk setup, office, city, nature)
        - Aspect ratio: 16:9 landscape
        {brand}
        
        Article topic:
        {content}
      `
      )
        .pipe(structuredOutput)
        .invoke({
          content: state.load.description || state.description,
          brand: state.brandVisual ? `- ${state.brandVisual}` : '',
        });

    // OpenaiService.generateImage = gpt-image-2 (DallEAPIWrapper pointed at
    // 'chatgpt-image-latest', which our key cannot call), pLimit-bounded and
    // metered. Out of credits / generation failure degrades to a text-only
    // post — an autopost must never die on the image step.
    let image = '';
    let imageSkipped: 'credits' | 'failed' | undefined;
    try {
      image = await this._subscriptionService.useCreditByOrgId(
        state.body.organizationId,
        'ai_images',
        () =>
          this._openaiService.generateImage(
            generatedTextToBeSentToDallE,
            true,
            // The prompt above asks for 16:9; the picture was made square.
            'landscape',
            { orgId: state.body.organizationId, engine: 'autopost' }
          )
      ) || '';
    } catch (err) {
      image = '';
      imageSkipped =
        err instanceof HttpException && err.getStatus() === 402
          ? 'credits'
          : 'failed';
    }

    const persisted = image ? await this.persistImage(image) : '';
    return {
      ...state,
      image: persisted,
      imageSkipped: persisted ? undefined : imageSkipped ?? 'failed',
    };
  }

  // Persist an OG/AI image into our own storage. OG images hotlink a third-party
  // CDN and DALL-E URLs expire (~1h) — fatal once the post is a draft published
  // later. On failure, degrade to no image rather than storing a dead URL.
  private async persistImage(urlOrData: string): Promise<string> {
    if (!urlOrData) {
      return '';
    }
    try {
      const normalized = await toInstagramSafeAspect(urlOrData);
      return await storage.uploadSimple(normalized);
    } catch {
      return '';
    }
  }

  private getContentForProvider(
    providerIdentifier: string,
    state: WorkflowChannelsState
  ): string {
    if (!state.platformContent) {
      return state.description || '';
    }
    const providerMap: Record<string, keyof PlatformContent> = {
      linkedin: 'linkedin',
      'linkedin-page': 'linkedin',
      twitter: 'twitter',
      x: 'twitter',
      instagram: 'instagram',
      // The same Instagram, signed in without a Facebook Page.
      'instagram-standalone': 'instagram',
      facebook: 'facebook',
      'facebook-page': 'facebook',
      threads: 'instagram',
      tiktok: 'generic',
      youtube: 'generic',
      pinterest: 'generic',
    };
    const key = providerMap[providerIdentifier] || 'generic';
    return state.platformContent[key] || state.description || '';
  }

  async schedulePost(state: WorkflowChannelsState) {
    // Image-required platforms (Instagram, Pinterest) can't publish a text-only
    // post; drop them when no image was produced rather than failing at publish.
    let integrations = state.image
      ? state.integrations
      : state.integrations.filter(
          (i) =>
            !AutopostService.IMAGE_REQUIRED_PROVIDERS.has(i.providerIdentifier)
        );
    if (integrations.length === 0) {
      // Every channel needs an image and there is none (generation failed or
      // credits ran out). Returning here moved the cursor past the article
      // for good; failing keeps it, and the next run tries again.
      if (state.integrations.length) {
        throw new Error(
          'This article needs an image for the selected channels and none could be made. It will be tried again on the next run.'
        );
      }
      return;
    }

    const orgId = integrations[0].organizationId;

    // The post and the feed's cursor are two writes. A worker killed between
    // them left the cursor behind, and the retry posted the same article
    // again. Channels that already have it are left out; with none
    // left, update-url moves the cursor on.
    const done = await this._postsService.channelsWithRecentAutopost(
      orgId,
      integrations.map((i) => i.id),
      state.load.url
    );
    if (done.size) {
      integrations = integrations.filter((i) => !done.has(i.id));
      if (!integrations.length) {
        return;
      }
    }

    const useSlot = state.body.onSlot;
    const date = useSlot
      ? (await this._postsService.findFreeDateTime(orgId)) + 'Z'
      : new Date().toISOString();

    // The monthly allowance is checked again where the post is written, so
    // two runs at once cannot both take the last post of the month.
    const cap = await this._subscriptionService.postCap(orgId, new Date());
    const write = (channels: Integration[]) =>
      this._postsService.createPost(
        orgId,
        {
          date,
          order: makeId(10),
          shortLink: false,
          // useSlot -> 'schedule' queues the post at the next free slot so it
          // actually auto-publishes (legacy 'draft' created a never-published draft
          // despite the "post on next available slot" label). !useSlot -> publish now.
          type: useSlot ? 'schedule' : 'now',
          tags: [],
          posts: channels.map((i) => ({
            settings: {
              __type: i.providerIdentifier as any,
              title: '',
              tags: [] as never[],
              subreddit: [] as never[],
              // Instagram's DTO requires post_type. Publishing tolerates the gap
              // (provider defaults to a feed post), but a failed post can't be
              // re-published from the editor — validation blocks Update until the
              // user picks a type by hand.
              ...(i.providerIdentifier.startsWith('instagram')
                ? { post_type: 'post' as const }
                : {}),
            },
            group: makeId(10),
            integration: { id: i.id },
            value: [
              {
                id: makeId(10),
                delay: 0,
                content:
                  this.getContentForProvider(i.providerIdentifier, state) +
                  '\n\n' +
                  state.load.url,
                image: !state.image
                  ? []
                  : [
                      {
                        id: makeId(10),
                        name: makeId(10),
                        path: state.image,
                        organizationId: orgId,
                      },
                    ],
              },
            ],
          })),
        },
        'AUTOPOST',
        cap
      );

    try {
      await write(integrations);
    } catch (err: any) {
      // A LinkedIn Page that already has its one post of the day refuses the
      // whole request, so an X or Facebook channel of the same feed waited
      // with it. Each channel is then written on its own: the others post now,
      // the Page's refusal is thrown on so the cursor stays on the article,
      // and the next run (which skips channels that have it) tries the Page.
      if (err?.message !== LINKEDIN_PAGES_LIMITS_MESSAGE) {
        throw err;
      }
      if (integrations.length < 2) {
        (err as LinkedinLimitRefusal).refusedChannels = integrations.map(
          (i) => i.id
        );
        throw err;
      }
      let refused: LinkedinLimitRefusal | undefined;
      const refusedChannels: string[] = [];
      for (const channel of integrations) {
        try {
          await write([channel]);
        } catch (e: any) {
          if (e?.message !== LINKEDIN_PAGES_LIMITS_MESSAGE) {
            throw e;
          }
          refused = e;
          refusedChannels.push(channel.id);
        }
      }
      if (refused) {
        refused.refusedChannels = refusedChannels;
        throw refused;
      }
    }
  }

  async updateUrl(state: WorkflowChannelsState) {
    if (state.holdCursor) {
      return;
    }
    await this._autopostsRepository.updateUrl(state.id, state.load.url);
  }

  async startAutopost(id: string) {
    const getPost = await this._autopostsRepository.getAutopost(id);
    if (!getPost || !getPost.active) {
      return;
    }

    let loads: { date: any; url: string; description: string }[];

    if (!getPost.lastUrl) {
      // First activation: consider only the newest item so we never replay the
      // whole feed history.
      const newest = await this.loadXML(getPost.url);
      if (!newest.success) {
        return;
      }
      // "Should we sync the current last post?" — Yes posts the newest
      // article now; otherwise it is remembered as seen and only later ones
      // are posted. (The form already saves it as seen on "No".)
      if (!getPost.syncLast) {
        await this._autopostsRepository.updateUrl(id, newest.url);
        return;
      }
      loads = [
        {
          date: newest.date,
          url: newest.url,
          description: newest.description,
        },
      ];
    } else {
      loads = await this.loadNewLoads(getPost.url, getPost.lastUrl);
    }

    if (!loads.length) {
      return;
    }

    const integrations = await this._integrationService.getIntegrationsList(
      getPost.organizationId
    );

    const parseIntegrations = JSON.parse(getPost.integrations || '[]') || [];
    const neededIntegrations = integrations.filter((i) =>
      parseIntegrations.some((ii: any) => ii.id === i.id)
    );

    const selected =
      parseIntegrations.length === 0 ? integrations : neededIntegrations;

    const integrationsToSend = selected.filter(
      (i) => !AutopostService.VIDEO_ONLY_PROVIDERS.has(i.providerIdentifier)
    );
    if (integrationsToSend.length === 0) {
      return;
    }

    // Auto Post counts against the plan's posts a month like any other post
    // (it wrote past the cap, a trial's 30 included). Asked
    // before the AI writes anything; the article waits for the next run, when
    // the month or the plan may have room again.
    const cap = await this._subscriptionService.postCap(
      getPost.organizationId,
      new Date()
    );
    if (
      cap &&
      (await this._postsService.postCapReached(
        getPost.organizationId,
        cap.anchor,
        cap.limit,
        integrationsToSend.map(() => ({}))
      ))
    ) {
      return;
    }

    const app = AutopostService.state()
      .addNode('load-brand', this.loadBrand.bind(this))
      .addNode('generate-description', this.generateDescription.bind(this))
      .addNode('generate-picture', this.generatePicture.bind(this))
      .addNode('schedule-post', this.schedulePost.bind(this))
      .addNode('update-url', this.updateUrl.bind(this))
      .addEdge(START, 'load-brand')
      .addEdge('load-brand', 'generate-description')
      .addConditionalEdges(
        'generate-description',
        (state: WorkflowChannelsState) => {
          if (!state.description) {
            return 'schedule-post';
          }
          if (state.body.addPicture) {
            return 'generate-picture';
          }
          return 'schedule-post';
        }
      )
      .addEdge('generate-picture', 'schedule-post')
      .addEdge('schedule-post', 'update-url')
      .addEdge('update-url', END)
      .compile();

    // Oldest-first so update-url advances lastUrl in order. Stop on the first
    // failure (and surface it) so lastUrl never skips past an unposted item —
    // the hourly run resumes from there next time.
    let postsWithoutImage = 0;
    // A LinkedIn Page full for the day leaves the run with its refusal; the
    // other channels go on with the later articles, and the cursor stays on
    // the first article the Page is missing (holdCursor), so the Page gets
    // every article in order on its next free days.
    let channels = integrationsToSend;
    let holdCursor = false;
    for (const load of loads) {
      try {
        const result = await app.invoke(
          {
            messages: [],
            id,
            body: getPost,
            load,
            integrations: channels,
            holdCursor,
          },
          {
            callbacks: [
              new AiUsageCallbackHandler({
                organizationId: getPost.organizationId,
                engine: 'autopost',
                model: aiModel('textLight'),
              }),
            ],
          }
        );
        if (result?.imageSkipped === 'credits') {
          postsWithoutImage++;
        }
      } catch (err) {
        await this.notifyFailure(getPost, err, load.url);
        const refused = (err as LinkedinLimitRefusal)?.refusedChannels;
        if (
          (err as Error)?.message !== LINKEDIN_PAGES_LIMITS_MESSAGE ||
          !refused?.length
        ) {
          break;
        }
        holdCursor = true;
        channels = channels.filter((c) => !refused.includes(c.id));
        if (!channels.length) {
          break;
        }
      }
    }

    // An autopost that quietly drops the picture looks like a bug from the
    // outside. Say it once per run, in the app only — the email policy keeps
    // routine notices off the sender reputation.
    if (postsWithoutImage) {
      await this._notificationService.inAppNotification(
        getPost.organizationId,
        'Auto-post published without images',
        `${postsWithoutImage} auto-post${
          postsWithoutImage > 1 ? 's went' : ' went'
        } out without a picture: your image credits for this billing cycle are used up. The text was published as normal.`,
        false,
        false,
        'info'
      );
    }
  }
}
