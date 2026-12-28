import {
  PostImageFormat,
  PostImageLimit,
} from '@gitroom/nestjs-libraries/upload/postable.image';
import { NO_PAGE_PERMISSION } from '@gitroom/nestjs-libraries/integrations/social/page.permission';
import { exchangeMetaUserToken, verifyMetaSdkToken } from '@gitroom/nestjs-libraries/integrations/social/meta.sdk.token';
import { META_GRAPH_API_VERSION } from '@gitroom/nestjs-libraries/integrations/social/meta.graph.version';
import { Logger } from '@nestjs/common';
import { numericId } from '@gitroom/nestjs-libraries/integrations/social/numeric.id';
import {
  AnalyticsData,
  AuthTokenDetails,
  MediaContent,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { timer } from '@gitroom/helpers/utils/timer';
import dayjs from 'dayjs';
import {
  BadBody,
  NotEnoughScopes,
  ProcessingTimeout,
  RefreshToken,
  SocialAbstract,
  ValidityMedia,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { InstagramDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/instagram.dto';
import { Integration } from '@prisma/client';
import { Rules } from '@gitroom/nestjs-libraries/chat/rules.description.decorator';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import { percentageChangeFromSeries } from '@gitroom/nestjs-libraries/integrations/social/analytics.utils';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { toInstagramSafeAspect } from '@gitroom/nestjs-libraries/integrations/social/instagram.aspect';

// What a 2207051 ("action is blocked") answer shows the customer; also the
// sign publishContainer looks for.
export const IG_BLOCKED = 'Instagram blocked your request';

// The same for 2207032 ("Create media fail, please try to re-create media").
export const IG_CREATE_FAILED = 'Failed to create media, please try again';
const IG_CREATE_ATTEMPTS = 3;

// Instagram's limit for alt_text on an image container (upstream 63ae45050).
export const IG_ALT_TEXT_MAX = 1000;

// Meta: "Carousels are limited to 20 images, videos, or a mix of the two"
// (instagram-platform/content-publishing).
export const IG_CAROUSEL_MAX = 20;
// Meta's reference for POST /media: "A list of up to 3 instagram usernames".
export const IG_COLLABORATORS_MAX = 3;
/** What the customer reads when a post has too many pictures and videos. */
export const instagramOverLimit = (count: number) =>
  `Instagram allows up to ${IG_CAROUSEL_MAX} photos or videos in one post. You have ${count}, so remove ${count - IG_CAROUSEL_MAX}.`;

// Meta's Help Center: a professional account needs this many.
const TRIAL_REEL_FOLLOWERS = 200;
export const TRIAL_REEL_REFUSED =
  'Instagram offers Trial Reels only to public accounts with at least 200 followers. Untick Trial Reel and try again to publish it as a regular Reel.';

@Rules(
  "Instagram should have at least one attachment, up to 20 pictures and videos together (a carousel). For a story every picture or video is published as its own story, in order. Up to 3 collaborators, not on stories"
)
export class InstagramProvider
  extends SocialAbstract
  implements SocialProvider
{
  private readonly _logger = new Logger(InstagramProvider.name);
  identifier = 'instagram';
  name = 'Instagram\n(with Facebook Page)';
  isBetweenSteps = true;
  multiAdd = true;
  noRefreshBeforeCall = true;
  // Meta: "JPEG is the only image format supported", posts and stories alike.
  // WebP is refused; PNG goes through today, but the documentation does not
  // promise it.
  acceptedImages: PostImageFormat[] = ['jpeg'];
  // Image specifications: 8 MB. The width is scaled by Instagram itself.
  maxImageSize: PostImageLimit = { bytes: 8 * 1024 * 1024 };
  pageRequiredToPost = true;
  toolTip = 'Instagram must be business and connected to a Facebook page';
  scopes = [
    'instagram_basic',
    'pages_show_list',
    'pages_read_engagement',
    'business_management',
    'instagram_content_publish',
    'instagram_manage_insights',
    'instagram_manage_comments',
  ];
  // instagram_manage_comments holds Advanced Access on this app, so Meta grants
  // it to every user and first comment works for everyone — but it is asked for,
  // not required. Requiring a scope is exactly what broke connect for every
  // external user in #188: the moment Meta moves one back to Standard, or it
  // stops appearing (which is what we mistakenly believed had happened to this
  // one), checkScopes rejects the entire connect. Asked-not-required degrades to
  // "the feature hides itself on that channel", and the publish workflow reports
  // it instead of dropping the comment in silence.
  optionalScopes = ['instagram_manage_comments'];
  commentScope = 'instagram_manage_comments';
  override maxConcurrentJob = 400;
  editor = 'normal' as const;
  dto = InstagramDto;
  private storage = UploadFactory.createStorage();
  maxLength() {
    return 2200;
  }

  commentWithoutText() {
    return 'An Instagram comment needs text.';
  }

  override async checkValidity(
    [firstPost]: Array<ValidityMedia[]>,
    settings: any
  ): Promise<string | true> {
    if (!firstPost?.length) {
      return 'Should have at least one media';
    }
    if (firstPost.length > IG_CAROUSEL_MAX) {
      return instagramOverLimit(firstPost.length);
    }
    if (
      settings?.post_type !== 'story' &&
      (settings?.collaborators?.length ?? 0) > IG_COLLABORATORS_MAX
    ) {
      return `Instagram allows up to ${IG_COLLABORATORS_MAX} collaborators on one post`;
    }
    if (settings?.is_trial_reel) {
      if ((firstPost?.length ?? 0) > 1) {
        return 'Trial Reels can only have one video';
      }
      const hasVideo = firstPost?.some(
        (f) => (f?.path?.indexOf?.('mp4') ?? -1) > -1
      );
      if (!hasVideo) {
        return 'Trial Reels must be a video';
      }
    }
    if (firstPost.some((f) => (f?.alt?.length ?? 0) > IG_ALT_TEXT_MAX)) {
      return `Instagram alt text can be up to ${IG_ALT_TEXT_MAX} characters`;
    }
    return true;
  }

  // For the composer, which greys the option out on an account too small for it.
  // An unknown count blocks nothing: scheduling asks Instagram itself.
  async trialReels(
    token: string,
    _data: unknown,
    igId: string,
    _integration?: unknown,
    type = 'graph.facebook.com'
  ): Promise<{ offered: boolean }> {
    try {
      const [accessToken] = token.split('___');
      const response = await this.httpFetch(
        `https://${type}/${META_GRAPH_API_VERSION}/${igId}?fields=followers_count&access_token=${accessToken}`,
        { signal: AbortSignal.timeout(10_000) }
      );
      const { followers_count: followers } = await response.json();
      return {
        offered: !(
          typeof followers === 'number' && followers < TRIAL_REEL_FOLLOWERS
        ),
      };
    } catch {
      return { offered: true };
    }
  }

  // Meta has no field that says whether an account can use Trial Reels: it
  // refuses the container, so the customer found out when the post was due.
  // A container publishes nothing and expires after a day. Only Instagram's
  // own "not on this account" counts as a no; anything else (an expired
  // token, a limit, a timeout) is unknown and must not stop the scheduling.
  async trialReelSupport(
    igId: string,
    token: string,
    videoUrl: string,
    type = 'graph.facebook.com'
  ): Promise<'yes' | 'no' | 'unknown'> {
    try {
      const [accessToken] = token.split('___');
      const params = new URLSearchParams({
        media_type: 'REELS',
        video_url: videoUrl,
        trial_params: JSON.stringify({ graduation_strategy: 'MANUAL' }),
        access_token: accessToken,
      });
      const response = await this.httpFetch(
        `https://${type}/${META_GRAPH_API_VERSION}/${igId}/media?${params}`,
        { method: 'POST', signal: AbortSignal.timeout(10_000) }
      );
      if (response.ok) {
        return 'yes';
      }
      const { error } = await response.json();
      return error?.error_subcode === 2207081 ? 'no' : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  async refreshToken(refresh_token: string): Promise<AuthTokenDetails> {
    return {
      refreshToken: '',
      expiresIn: 0,
      accessToken: '',
      id: '',
      name: '',
      picture: '',
      username: '',
    };
  }

  public override handleErrors(
    body: string,
    status: number
  ):
    | {
        type: 'refresh-token' | 'bad-body' | 'retry';
        value: string;
      }
    | undefined {
    if (body.indexOf('An unknown error occurred') > -1) {
      return {
        type: 'retry' as const,
        value: 'An unknown error occurred, please try again later',
      };
    }
    // Instagram caps how many Trial Reels an account may publish (upstream
    // 66d21018).
    if (body.indexOf('2207078') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'Instagram Trial Reel publish limit reached for this account, please try again later or publish the post as a regular Reel',
      };
    }
    // The "Paid partnership" label on an account without branded content.
    if (/not eligible for branded content/i.test(body)) {
      return {
        type: 'bad-body' as const,
        value:
          'This Instagram account cannot use the "Paid partnership" label yet. Turn on branded content in the Instagram app, or untick the label and try again',
      };
    }
    if (body.indexOf('2207081') > -1) {
      return {
        type: 'bad-body' as const,
        value: TRIAL_REEL_REFUSED,
      };
    }

    if (
      body.indexOf('REVOKED_ACCESS_TOKEN') > -1 ||
      body.indexOf('"error_subcode":33') > -1
    ) {
      return {
        type: 'refresh-token' as const,
        value:
          'Something is wrong with your connected user, please re-authenticate',
      };
    }

    if (
      body.toLowerCase().indexOf('the user is not an instagram business') > -1
    ) {
      return {
        type: 'refresh-token' as const,
        value:
          'Your Instagram account is not a business account, please convert it to a business account',
      };
    }

    if (body.toLowerCase().indexOf('session has been invalidated') > -1) {
      return {
        type: 'refresh-token' as const,
        value:
          // Meta ends the session when the password changes or access to the
          // app is removed; a reconnect is all it takes, no waiting.
          'Your Instagram session has ended, usually because the account password was changed or access to the app was removed. Please reconnect the channel.',
      };
    }

    if (body.indexOf('2207050') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Instagram user is restricted',
      };
    }

    // Media download/upload errors
    if (body.indexOf('2207003') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Timeout downloading media, please try again',
      };
    }

    if (body.indexOf('2207020') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Media expired, please upload again',
      };
    }

    if (body.indexOf('2207032') > -1) {
      return {
        type: 'bad-body' as const,
        value: IG_CREATE_FAILED,
      };
    }

    if (body.indexOf('2207053') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          "Instagram failed to upload the video. If it exceeds Instagram's limits (300MB, 1920px width, 25Mbps bitrate), export a smaller version and try again",
      };
    }

    // Transient on Instagram's side (upstream b95e1e2cb).
    if (body.indexOf('2207052') > -1) {
      return {
        type: 'retry' as const,
        value: 'Media fetch failed, please try again',
      };
    }

    if (body.indexOf('2207057') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Invalid thumbnail offset for video',
      };
    }

    if (body.indexOf('2207026') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Unsupported video format',
      };
    }

    if (body.indexOf('2207023') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Unknown media type',
      };
    }

    if (body.indexOf('2207006') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Media not found, please upload again',
      };
    }

    if (body.indexOf('2207008') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Media builder expired, please try again',
      };
    }

    // Content validation errors
    if (body.indexOf('2207028') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Carousel validation failed',
      };
    }

    if (body.indexOf('2207010') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Caption is too long',
      };
    }

    // Product tagging errors
    if (body.indexOf('2207035') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Product tag positions not supported for videos',
      };
    }

    if (body.indexOf('2207036') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Product tag positions required for photos',
      };
    }

    if (body.indexOf('2207037') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Product tag validation failed',
      };
    }

    if (body.indexOf('2207040') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Too many product tags',
      };
    }

    // Image format/size errors
    if (body.indexOf('2207004') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Image is too large',
      };
    }

    if (body.indexOf('2207005') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Unsupported image format',
      };
    }

    if (body.indexOf('2207009') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Aspect ratio not supported, must be between 4:5 to 1.91:1',
      };
    }

    if (body.indexOf('Page request limit reached') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Page posting for today is limited, please try again tomorrow',
      };
    }

    if (body.indexOf('2207042') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'You have reached the maximum of 25 posts per day, allowed for your account',
      };
    }

    if (body.indexOf('(#200)') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'Facebook rejected the post due to missing permissions. Make sure your Facebook account has full content access to the Page linked to this Instagram account, then reconnect the channel.',
      };
    }

    if (body.indexOf('Not enough permissions to post') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Not enough permissions to post',
      };
    }

    if (body.indexOf('36003') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Aspect ratio not supported, must be between 4:5 to 1.91:1',
      };
    }

    // Meta put the account behind a checkpoint: every post fails until the
    // user logs in on Instagram. Our "refresh-token" marks the channel for
    // reconnecting (Instagram has no token refresh), so later posts stop
    // failing one by one and the user is told what to do (upstream 28730a0c).
    if (
      body.indexOf('You cannot access the app till you log in to') > -1 ||
      body.indexOf('needs to complete a checkpoint') > -1 ||
      body.indexOf('Session key is malformed') > -1
    ) {
      return {
        type: 'refresh-token' as const,
        value:
          'Instagram requires you to log in at instagram.com and follow its instructions before posting can resume. After that, please reconnect this channel.',
      };
    }

    if (body.indexOf('190,') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'The account is missing some permissions to perform this action, please re-add the account and allow all permissions',
      };
    }

    if (body.indexOf('36001') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Invalid Instagram image resolution max: 1920x1080px',
      };
    }

    if (body.indexOf('2207051') > -1) {
      return {
        type: 'bad-body' as const,
        value: IG_BLOCKED,
      };
    }

    if (body.indexOf('2207001') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'Instagram detected that your post is spam, please try again with different content',
      };
    }

    if (body.indexOf('1772107') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'Instagram did not add the comment, the post itself was published. Please try again with different comment text',
      };
    }

    if (body.indexOf('2207082') > -1) {
      return {
        type: 'retry' as const,
        value:
          'Instagram could not process this video. If you attached audio to a video that has no sound track, set the original video volume to 0 and try again',
      };
    }

    if (body.indexOf('2207085') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'Instagram could not process the video, please check the video format, duration and resolution and try again',
      };
    }

    if (body.indexOf('2207077') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Instagram Video download failed',
      };
    }

    if (body.indexOf('too little or too many attachments') > -1) {
      return {
        type: 'bad-body' as const,
        value: `Instagram carousel should have between 2 and ${IG_CAROUSEL_MAX} media attachments`,
      }
    }

    // "The media is not ready for publishing, please wait for a moment":
    // Instagram says it right after the container stopped reporting
    // IN_PROGRESS, and nothing was published. Retry, like 2207052, instead of
    // failing the post at once (upstream 38cbaeb44).
    if (body.indexOf('2207027') > -1) {
      return {
        type: 'retry' as const,
        value: 'Instagram media was not ready for publishing, please try again',
      };
    }

    if (body.indexOf('2207018') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'One of the collaborators could not be tagged, please check the username is correct, the account is public, and that it allows collaborator invites',
      };
    }

    if (body.indexOf('param collaborators is not allowed') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Collaborators are not allowed for carousel',
      };
    }

    return undefined;
  }

  // Instagram sometimes answers media_publish with 2207051 ("action is
  // blocked") and still publishes the container (upstream ae0a642b0). Failing
  // there marks a live post as failed; ask Instagram first and take the media
  // it created. Any other outcome keeps the original error. Feed posts only:
  // the /media edge does not list stories, so its newest item would be some
  // other post. The media is matched by its caption among the newest few:
  // the newest alone may be a post published in between.
  // Called once the post is live: a failure here must not fail the publish.
  // It marked a published post as failed, mailed the customer about it and
  // sent the activity into a retry (upstream #1681). Without a permalink the
  // post links to the profile.
  async permalinkOf(
    type: string,
    mediaId: string,
    token: string,
    integration?: Pick<Integration, 'profile'>
  ): Promise<string> {
    const fallback = `https://www.instagram.com/${integration?.profile || ''}`;
    try {
      const { permalink } = await (
        await this.fetch(
          `https://${type}/${META_GRAPH_API_VERSION}/${mediaId}?fields=permalink&access_token=${token}`
        )
      ).json();
      return permalink || fallback;
    } catch (err) {
      this._logger.warn(
        `Published ${mediaId}, permalink not available: ${
          (err as Error)?.message || err
        }`
      );
      return fallback;
    }
  }

  // Instagram fails container creation with 2207032 now and then and asks to
  // create it again; the post failed on the first one. Nothing is published at
  // this point, so a new container is safe. It is not a retry in handleErrors:
  // that would also resend media_publish.
  private async createContainer(url: string): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      try {
        const { id } = await (await this.fetch(url, { method: 'POST' })).json();
        return id;
      } catch (err) {
        if (
          attempt >= IG_CREATE_ATTEMPTS ||
          !(err instanceof BadBody) ||
          err.message !== IG_CREATE_FAILED
        ) {
          throw err;
        }
        await timer(5000);
      }
    }
  }

  // A story answered with 2207032 may be live all the same. The /media edge
  // does not list stories, so the container's own status is the only answer:
  // the container id then stands in for the media id.
  private async publishStory(
    type: string,
    igId: string,
    creationId: string,
    accessToken: string,
    checkToken: string
  ): Promise<string> {
    try {
      const { id } = await (
        await this.fetch(
          `https://${type}/${META_GRAPH_API_VERSION}/${igId}/media_publish?creation_id=${creationId}&access_token=${accessToken}&field=id`,
          {
            method: 'POST',
          }
        )
      ).json();
      return id;
    } catch (err) {
      if (
        !(err instanceof BadBody) ||
        err.message !== IG_CREATE_FAILED ||
        (await this.containerStatus(type, creationId, checkToken)) !==
          'PUBLISHED'
      ) {
        throw err;
      }
      return creationId;
    }
  }

  private async containerStatus(
    type: string,
    creationId: string,
    checkToken: string
  ): Promise<string> {
    try {
      const { status_code } = await (
        await this.fetch(
          `https://${type}/${META_GRAPH_API_VERSION}/${creationId}?fields=status_code&access_token=${checkToken}`,
          undefined,
          '',
          0,
          true
        )
      ).json();
      this._logger.warn(
        `Instagram refused media_publish for container ${creationId}: status ${status_code}`
      );
      return status_code;
    } catch {
      this._logger.error(
        `Instagram refused media_publish for container ${creationId}: status probe failed`
      );
      return '';
    }
  }

  async publishContainer(
    type: string,
    igId: string,
    creationId: string,
    accessToken: string,
    checkToken: string,
    caption = ''
  ): Promise<string> {
    try {
      const { id } = await (
        await this.fetch(
          `https://${type}/${META_GRAPH_API_VERSION}/${igId}/media_publish?creation_id=${creationId}&access_token=${accessToken}&field=id`,
          {
            method: 'POST',
          }
        )
      ).json();
      return id;
    } catch (err) {
      if (
        !(err instanceof BadBody) ||
        ![IG_BLOCKED, IG_CREATE_FAILED].includes(err.message)
      ) {
        throw err;
      }
      const mediaId = await this.publishedMediaId(
        type,
        igId,
        creationId,
        checkToken,
        caption
      );
      if (!mediaId) {
        throw err;
      }
      return mediaId;
    }
  }

  private async publishedMediaId(
    type: string,
    igId: string,
    creationId: string,
    checkToken: string,
    caption: string
  ): Promise<string> {
    try {
      const { status_code } = await (
        await this.fetch(
          `https://${type}/${META_GRAPH_API_VERSION}/${creationId}?fields=status_code&access_token=${checkToken}`,
          undefined,
          '',
          0,
          true
        )
      ).json();
      const { data } =
        status_code === 'PUBLISHED'
          ? await (
              await this.fetch(
                `https://${type}/${META_GRAPH_API_VERSION}/${igId}/media?fields=id,caption&limit=5&access_token=${checkToken}`,
                undefined,
                '',
                0,
                true
              )
            ).json()
          : { data: [] };
      const wanted = caption.trim();
      const matches = (data || []).filter(
        (m: { caption?: string }) => (m.caption || '').trim() === wanted
      );
      // Exactly one: two posts with the same caption cannot be told apart.
      const mediaId = matches.length === 1 ? matches[0].id : '';
      this._logger.warn(
        `Instagram blocked media_publish for container ${creationId}: status ${status_code}, media ${mediaId || 'none'}`
      );
      return mediaId;
    } catch (e) {
      this._logger.error(
        `Instagram blocked media_publish for container ${creationId}: status probe failed`
      );
      return '';
    }
  }

  // A container Instagram could not process (ERROR) or that ran out of time
  // (EXPIRED) used to fall through to media_publish, which failed with an
  // unrelated message. Fail with the reason Instagram gave, curated where we
  // know it (upstream f4bd43f2, c693a97e).
  failedContainer(statusCode: string, reason?: string) {
    if (statusCode !== 'ERROR' && statusCode !== 'EXPIRED') {
      return;
    }
    const json = JSON.stringify({ status_code: statusCode, status: reason });
    const handled = this.handleErrors(reason || '', 200);
    if (handled?.type === 'refresh-token') {
      throw new RefreshToken(this.identifier, json, '{}', handled.value);
    }
    throw new BadBody(
      this.identifier,
      json,
      '{}',
      // Meta sometimes repeats the status code as the reason ("ERROR"),
      // which tells the user nothing (upstream 38918c2f9).
      handled?.value ||
        (reason !== statusCode && reason) ||
        'Instagram could not process the media'
    );
  }

  async reConnect(
    id: string,
    requiredId: string,
    token: string
  ): Promise<Omit<AuthTokenDetails, 'refreshToken' | 'expiresIn'>> {
    const [accessToken, userToken] = token.split('___');
    const findPage = (await this.pages(accessToken)).find(
      (p) => p.id === requiredId
    );

    const information = await this.fetchPageInformation(accessToken, {
      id: requiredId,
      pageId: findPage?.pageId!,
    });

    return {
      id: information.id,
      name: information.name,
      accessToken: information.access_token,
      picture: information.picture,
      username: information.username,
    };
  }

  async generateAuthUrl() {
    const state = makeSecureId(6);
    return {
      url:
        `https://www.facebook.com/${META_GRAPH_API_VERSION}/dialog/oauth` +
        `?client_id=${process.env.FACEBOOK_APP_ID}` +
        `&redirect_uri=${encodeURIComponent(
          `${process.env.FRONTEND_URL}/integrations/social/instagram`
        )}` +
        `&state=${state}` +
        `&scope=${encodeURIComponent(this.scopes.join(','))}` +
        // Meta only asks again for a permission declined before with
        // rerequest; a reconnect must be able to grant the optional ones.
        `&auth_type=rerequest`,
      codeVerifier: makeSecureId(10),
      state,
    };
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh: string;
  }) {
    const getAccessToken = await (
      await fetch(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/oauth/access_token` +
          `?client_id=${process.env.FACEBOOK_APP_ID}` +
          `&redirect_uri=${encodeURIComponent(
            `${process.env.FRONTEND_URL}/integrations/social/instagram${
              params.refresh ? `?refresh=${params.refresh}` : ''
            }`
          )}` +
          `&client_secret=${process.env.FACEBOOK_APP_SECRET}` +
          `&code=${params.code}`
      )
    ).json();

    return this.userTokenDetails(
      await exchangeMetaUserToken(getAccessToken.access_token)
    );
  }

  // The Facebook Login SDK in the mobile app signs the user in through the
  // installed Facebook app and hands us its user token instead of a code.
  async authenticateSdkToken(token: string) {
    const userId = await verifyMetaSdkToken(token);
    const details = await this.userTokenDetails(
      await exchangeMetaUserToken(token)
    );
    if (String(details.id) !== userId) {
      throw new NotEnoughScopes(
        'This Facebook sign-in was not issued for Postra. Please try again.'
      );
    }
    return details;
  }

  private async userTokenDetails(access_token: string) {
    const { data } = await (
      await fetch(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/permissions?access_token=${access_token}`
      )
    ).json();

    const permissions = data
      .filter((d: any) => d.status === 'granted')
      .map((p: any) => p.permission);
    this.checkScopes(
      this.scopes.filter((scope) => !this.optionalScopes.includes(scope)),
      permissions
    );

    const { id, name, picture } = await (
      await fetch(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me?fields=id,name,picture&access_token=${access_token}`
      )
    ).json();

    return {
      id,
      name,
      accessToken: access_token,
      refreshToken: access_token,
      expiresIn: dayjs().add(59, 'days').unix() - dayjs().unix(),
      picture: picture?.data?.url || '',
      username: '',
      grantedScopes: permissions,
    };
  }

  async pages(token: string) {
    const [accessToken, userToken] = token.split('___');
    const seenPageIds = new Set<string>();
    const allFacebookPages: any[] = [];

    const fetchPaginated = async (startUrl: string) => {
      let nextUrl: string | undefined = startUrl;
      while (nextUrl) {
        const response = await (await fetch(nextUrl)).json();
        if (response.data) {
          for (const page of response.data) {
            if (!seenPageIds.has(page.id)) {
              seenPageIds.add(page.id);
              allFacebookPages.push(page);
            }
          }
        }
        nextUrl = response.paging?.next;
      }
    };

    // Fetch pages the user explicitly shared during the OAuth dialog
    await fetchPaginated(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/accounts?fields=id,instagram_business_account,username,name,picture.type(large)&limit=100&access_token=${accessToken}`
    );

    // Also fetch pages via Business Manager API to discover pages
    // not selected during the OAuth page selection step
    try {
      let bizUrl:
        | string
        | undefined = `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/businesses?access_token=${accessToken}`;

      while (bizUrl) {
        const bizResponse = await (await fetch(bizUrl)).json();
        if (bizResponse.data) {
          for (const business of bizResponse.data) {
            try {
              await fetchPaginated(
                `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${business.id}/owned_pages?fields=id,instagram_business_account,username,name,picture.type(large)&limit=100&access_token=${accessToken}`
              );
            } catch {
              // Continue with other businesses
            }

            try {
              await fetchPaginated(
                `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${business.id}/client_pages?fields=id,instagram_business_account,username,name,picture.type(large)&limit=100&access_token=${accessToken}`
              );
            } catch {
              // Continue with other businesses
            }
          }
        }
        bizUrl = bizResponse.paging?.next;
      }
    } catch {
      // Business Manager API not available for all users
    }

    const onlyConnectedAccounts = await Promise.all(
      allFacebookPages
        .filter((f: any) => f.instagram_business_account)
        .map(async (p: any) => {
          return {
            pageId: p.id,
            ...(await (
              await fetch(
                `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${p.instagram_business_account.id}?fields=name,username,profile_picture_url&access_token=${accessToken}`
              )
            ).json()),
            id: p.instagram_business_account.id,
          };
        })
    );

    // `name` is the profile's optional display name and came back empty on
    // production, leaving the account picker with bare pictures. The handle is
    // always there; send both.
    return onlyConnectedAccounts.map((p: any) => ({
      pageId: p.pageId,
      id: p.id,
      name: p.name || p.username || '',
      username: p.username || '',
      picture: { data: { url: p.profile_picture_url } },
    }));
  }

  async fetchPageInformation(
    token: string,
    data: { pageId: string; id: string }
  ) {
    const [accessToken, userToken] = token.split('___');
    const pageId = numericId(data?.pageId);
    const accountId = numericId(data?.id);
    const { access_token, ...all } = await (
      await fetch(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${pageId}?fields=access_token,name,picture.type(large)&access_token=${accessToken}`
      )
    ).json();

    // A page reached through a business the user has no role on comes back
    // without a page token: the channel was saved with the token
    // "undefined___<user token>" and every publish failed (upstream #1719).
    if (!access_token) {
      throw new Error(NO_PAGE_PERMISSION);
    }

    const { id, name, profile_picture_url, username } = await (
      await fetch(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${accountId}?fields=username,name,profile_picture_url&access_token=${accessToken}`
      )
    ).json();

    return {
      id,
      name,
      picture: profile_picture_url,
      access_token: access_token + '___' + accessToken,
      username,
    };
  }

  // Instagram feed photos must sit within 4:5 (0.8) .. 1.91:1 or Meta rejects the
  // whole post with "Aspect ratio not supported" (2207009) — historically our
  // single biggest source of failed IG publishes. Center-crop any out-of-band feed
  // image just enough to clear validation and re-host it so Meta can fetch the URL.
  // Stories are full-screen (any ratio) and videos/Reels have their own bounds, so
  // both pass through untouched. Never blocks a post: on any failure the original
  // media is used and Meta's own error handling still applies.
  private async toInstagramSafeMedia(
    media: MediaContent[] | undefined,
    isStory: boolean
  ): Promise<MediaContent[]> {
    if (isStory || !media?.length) {
      return media || [];
    }
    return Promise.all(
      media.map(async (m) => {
        if (hasExtension(m.path, 'mp4')) {
          return m;
        }
        try {
          const normalized = await toInstagramSafeAspect(m.path);
          if (!normalized.startsWith('data:')) {
            return m; // already in-band, or could not be processed
          }
          return { ...m, path: await this.storage.uploadSimple(normalized) };
        } catch {
          // A re-host hiccup must never block a post — fall back to the original
          // media and let Meta's own validation/error handling take over.
          return m;
        }
      })
    );
  }

  async post(
    id: string,
    token: string,
    postDetails: PostDetails<InstagramDto>[],
    integration: Integration,
    type = 'graph.facebook.com'
  ): Promise<PostResponse[]> {
    const [accessToken, userToken] = token.split('___');
    const [firstPost] = postDetails;
    this._logger.debug(`Publishing to ${id}`);
    const isStory = firstPost.settings.post_type === 'story';
    const isTrialReel = !!firstPost.settings.is_trial_reel;
    const safeMedia = await this.toInstagramSafeMedia(
      firstPost?.media,
      isStory
    );
    // Collaborators go on the post itself: a single item, or the carousel
    // container — Meta refuses them on carousel children. Sent URL-encoded
    // and without a leading @, which Instagram rejects (2207018) and the tag
    // input keeps as typed (upstream a9aced7d, 0a8c28fb, 1de15370).
    const collaborators =
      firstPost?.settings?.collaborators?.length && !isStory
        ? `&collaborators=${encodeURIComponent(
            JSON.stringify(
              firstPost.settings.collaborators.map((p) =>
                p.label.replace(/^@+/, '')
              )
            )
          )}`
        : ``;
    // Meta refuses both labels on carousel children, so they follow the
    // collaborators: the item itself, or the carousel container. Paid
    // partnership exists only with Facebook Login.
    const labels = [
      firstPost?.settings?.made_with_ai === true ? '&is_ai_generated=true' : '',
      firstPost.settings.paid_partnership && type === 'graph.facebook.com'
        ? '&is_paid_partnership=true'
        : '',
    ].join('');
    const medias = await Promise.all(
      safeMedia.map(async (m) => {
        const caption =
          firstPost.media?.length === 1
            ? `&caption=${encodeURIComponent(firstPost.message)}`
            : ``;
        const isCarousel =
          (firstPost?.media?.length || 0) > 1 && !isStory
            ? `&is_carousel_item=true`
            : ``;
        const mediaType = hasExtension(m.path, 'mp4')
          ? firstPost?.media?.length === 1
            ? isStory
              ? `video_url=${m.path}&media_type=STORIES`
              : `video_url=${m.path}&media_type=REELS&thumb_offset=${
                  m?.thumbnailTimestamp || 0
                }`
            : isStory
            ? `video_url=${m.path}&media_type=STORIES`
            : `video_url=${m.path}&media_type=VIDEO&thumb_offset=${
                m?.thumbnailTimestamp || 0
              }`
          : isStory
          ? `image_url=${m.path}&media_type=STORIES`
          : `image_url=${m.path}`;

        // Alt text from the composer's media settings; Instagram takes it on
        // images only (single or carousel item), not on videos or stories.
        const altText =
          m.alt && !isStory && !hasExtension(m.path, 'mp4')
            ? `&alt_text=${encodeURIComponent(m.alt)}`
            : ``;

        const trialParams = isTrialReel
          ? `&trial_params=${encodeURIComponent(
              JSON.stringify({
                graduation_strategy:
                  firstPost.settings.graduation_strategy || 'MANUAL',
              })
            )}`
          : ``;

        const itemCollaborators =
          firstPost?.media?.length === 1 ? collaborators : ``;

        const photoId = await this.createContainer(
          `https://${type}/${META_GRAPH_API_VERSION}/${id}/media?${mediaType}${altText}${isCarousel}${itemCollaborators}${
            isCarousel ? '' : labels
          }${trialParams}&access_token=${accessToken}${caption}`
        );
        this._logger.debug(`Media container created for ${id}, waiting for processing`);

        let status = 'IN_PROGRESS';
        // Capped under the 10-min activity budget (H1): an unbounded poll
        // used to blow the activity timeout and the retry re-published.
        let processingAttempts = 0;
        while (status === 'IN_PROGRESS') {
          if (processingAttempts++ >= 14) {
            throw new ProcessingTimeout('instagram');
          }
          const { status_code, status: reason } = await (
            await this.fetch(
              `https://${type}/${META_GRAPH_API_VERSION}/${photoId}?access_token=${
                userToken || accessToken
              }&fields=status_code,status`,
              undefined,
              '',
              0,
              true
            )
          ).json();
          this.failedContainer(status_code, reason);
          await timer(30000);
          status = status_code;
        }
        this._logger.debug(`Media processed for ${id}`);

        return photoId;
      }) || []
    );

    if (isStory && medias.length > 1) {
      // Stories don't support carousels - publish each media as a separate story
      let lastMediaId = '';
      let lastPermalink = '';
      for (const [published, mediaCreationId] of medias.entries()) {
        let mediaId: string;
        try {
          mediaId = await this.publishStory(
            type,
            id,
            mediaCreationId,
            accessToken,
            userToken || accessToken
          );
        } catch (err) {
          if (!published) {
            throw err;
          }
          // The stories before this one are live. Any error that lets the
          // post run again (an expired token) would publish them twice.
          throw new BadBody(
            'instagram',
            '{}',
            '{}',
            `${published} of ${medias.length} Stories were published, the next one was refused: ${
              (err as Error)?.message || 'Unknown Error'
            }. Post only the remaining ones again`
          );
        }
        lastMediaId = mediaId;

        const permalink = await this.permalinkOf(
        type,
        mediaId,
        userToken || accessToken,
        integration
      );
        lastPermalink = permalink;
      }

      return [
        {
          id: firstPost.id,
          postId: lastMediaId,
          releaseURL: lastPermalink,
          status: 'success',
        },
      ];
    } else if (medias.length === 1) {
      const mediaId = isStory
        ? await this.publishStory(
            type,
            id,
            medias[0],
            accessToken,
            userToken || accessToken
          )
        : await this.publishContainer(
            type,
            id,
            medias[0],
            accessToken,
            userToken || accessToken,
            firstPost.message
          );

      const permalink = await this.permalinkOf(
        type,
        mediaId,
        userToken || accessToken,
        integration
      );

      return [
        {
          id: firstPost.id,
          postId: mediaId,
          releaseURL: permalink,
          status: 'success',
        },
      ];
    } else {
      const containerId = await this.createContainer(
        `https://${type}/${META_GRAPH_API_VERSION}/${id}/media?caption=${encodeURIComponent(
          firstPost?.message
        )}&media_type=CAROUSEL&children=${encodeURIComponent(
          medias.join(',')
        )}${collaborators}${labels}&access_token=${accessToken}`
      );

      let status = 'IN_PROGRESS';
      // Same cap as the per-media poll above: the carousel container poll was
      // still unbounded, so a container stuck on IN_PROGRESS ran until Temporal
      // killed the activity and the retry re-published the carousel.
      let carouselAttempts = 0;
      while (status === 'IN_PROGRESS') {
        if (carouselAttempts++ >= 14) {
          throw new ProcessingTimeout('instagram');
        }
        const { status_code, status: reason } = await (
          await this.fetch(
            `https://${type}/${META_GRAPH_API_VERSION}/${containerId}?fields=status_code,status&access_token=${
              userToken || accessToken
            }`,
            undefined,
            '',
            0,
            true
          )
        ).json();
        this.failedContainer(status_code, reason);
        await timer(30000);
        status = status_code;
      }

      const mediaId = await this.publishContainer(
        type,
        id,
        containerId,
        accessToken,
        userToken || accessToken,
        firstPost?.message || ''
      );

      const permalink = await this.permalinkOf(
        type,
        mediaId,
        userToken || accessToken,
        integration
      );

      return [
        {
          id: firstPost.id,
          postId: mediaId,
          releaseURL: permalink,
          status: 'success',
        },
      ];
    }
  }

  async comment(
    id: string,
    postId: string,
    lastCommentId: string | undefined,
    token: string,
    postDetails: PostDetails<InstagramDto>[],
    integration: Integration,
    type = 'graph.facebook.com'
  ): Promise<PostResponse[]> {
    const [accessToken, userToken] = token.split('___');
    const [commentPost] = postDetails;
    // Comments carry no media here, so without text there is nothing to send.
    if (!commentPost.message?.trim()) {
      throw new BadBody(this.identifier, '{}', '{}', this.commentWithoutText());
    }

    const { id: commentId } = await (
      await this.fetch(
        `https://${type}/${META_GRAPH_API_VERSION}/${postId}/comments?message=${encodeURIComponent(
          commentPost.message
        )}&access_token=${accessToken}`,
        {
          method: 'POST',
        }
      )
    ).json();

    // Get the permalink from the parent post
    const { permalink } = await (
      await this.fetch(
        `https://${type}/${META_GRAPH_API_VERSION}/${postId}?fields=permalink&access_token=${
          userToken || accessToken
        }`
      )
    ).json();

    return [
      {
        id: commentPost.id,
        postId: commentId,
        releaseURL: permalink,
        status: 'success',
      },
    ];
  }

  private setTitle(name: string) {
    switch (name) {
      case 'likes': {
        return 'Likes';
      }

      case 'followers': {
        return 'Followers';
      }

      case 'reach': {
        return 'Reach';
      }

      case 'follower_count': {
        return 'New Followers';
      }

      case 'views': {
        return 'Views';
      }

      case 'comments': {
        return 'Comments';
      }

      case 'shares': {
        return 'Shares';
      }

      case 'saves': {
        return 'Saves';
      }

      case 'replies': {
        return 'Replies';
      }
    }

    return '';
  }

  async checkToken(token: string, internalId: string): Promise<boolean> {
    try {
      const [accessToken] = token.split('___');
      const { error } = await (
        await fetch(
          `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${internalId}?fields=id&access_token=${accessToken}`
        )
      ).json();
      // 190 = token revoked/expired; transient errors keep the channel alive.
      return error?.code !== 190;
    } catch {
      return true;
    }
  }

  async analytics(
    id: string,
    token: string,
    date: number,
    type = 'graph.facebook.com'
  ): Promise<AnalyticsData[]> {
    const [accessToken, userToken] = token.split('___');
    const until = dayjs().startOf('day').unix();
    const since = dayjs().subtract(date, 'day').unix();

    const { data, ...all } = await (
      await fetch(
        `https://${type}/${META_GRAPH_API_VERSION}/${id}/insights?metric=follower_count,reach&access_token=${accessToken}&period=day&since=${since}&until=${until}`
      )
    ).json();

    const { data: data2, ...all2 } = await (
      await fetch(
        `https://${type}/${META_GRAPH_API_VERSION}/${id}/insights?metric_type=total_value&metric=likes,views,comments,shares,saves,replies&access_token=${accessToken}&period=day&since=${since}&until=${until}`
      )
    ).json();

    // How many followers the account has. The insights metric follower_count is
    // the new ones per day, and Instagram leaves it out below 100 followers.
    const { followers_count: followers } = await fetch(
      `https://${type}/${META_GRAPH_API_VERSION}/${id}?fields=followers_count&access_token=${accessToken}`
    )
      .then((res) => res.json())
      .catch(() => ({} as any));

    // If either insights call errored, log it (and don't let an undefined
    // payload throw on .map below — a single failed call should degrade to a
    // partial panel, not wipe the whole channel's analytics).
    if (!data || !data2) {
      this._logger.warn(
        `[analytics:instagram] partial/empty for ${id} - reach/follower error: ${
          (all as any)?.error?.message
        } | engagement error: ${(all2 as any)?.error?.message}`
      );
    }

    const analytics = [];

    if (typeof followers === 'number') {
      analytics.push({
        label: this.setTitle('followers'),
        percentageChange: 0,
        data: [{ total: followers, date: dayjs().format('YYYY-MM-DD') }],
      });
    }

    analytics.push(
      ...(data?.map((d: any) => {
        const series = d.values.map((v: any) => ({
          total: v.value,
          date: dayjs(v.end_time).format('YYYY-MM-DD'),
        }));
        return {
          label: this.setTitle(d.name),
          percentageChange: percentageChangeFromSeries(series),
          data: series,
        };
      }) || [])
    );

    analytics.push(
      ...((data2 || []).map((d: any) => ({
        label: this.setTitle(d.name),
        // Single lifetime total — no prior period to compare against, so no
        // trend (the UI hides the badge at 0).
        percentageChange: 0,
        data: [
          {
            total: d.total_value.value,
            date: dayjs().format('YYYY-MM-DD'),
          },
        ],
      })))
    );

    return analytics;
  }

  music(accessToken: string, data: { q: string }) {
    return this.fetch(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/music/search?q=${encodeURIComponent(
        data.q
      )}&access_token=${accessToken}`
    );
  }

  async postAnalytics(
    integrationId: string,
    token: string,
    postId: string,
    date: number,
    type = 'graph.facebook.com'
  ): Promise<AnalyticsData[]> {
    const [accessToken, userToken] = token.split('___');
    const today = dayjs().format('YYYY-MM-DD');

    try {
      // Fetch media insights from Instagram Graph API
      const { data } = await (
        await this.fetch(
          `https://${type}/${META_GRAPH_API_VERSION}/${postId}/insights?metric=views,reach,saved,likes,comments,shares&access_token=${accessToken}`
        )
      ).json();

      if (!data || data.length === 0) {
        return [];
      }

      const result: AnalyticsData[] = [];

      for (const metric of data) {
        const value = metric.values?.[0]?.value;
        if (value === undefined) continue;

        let label = '';

        switch (metric.name) {
          case 'views':
            label = 'Views';
            break;
          case 'reach':
            label = 'Reach';
            break;
          case 'engagement':
            label = 'Engagement';
            break;
          case 'saved':
            label = 'Saves';
            break;
          case 'likes':
            label = 'Likes';
            break;
          case 'comments':
            label = 'Comments';
            break;
          case 'shares':
            label = 'Shares';
            break;
        }

        if (label) {
          result.push({
            label,
            percentageChange: 0,
            data: [{ total: String(value), date: today }],
          });
        }
      }

      return result;
    } catch (err) {
      this._logger.warn(`Error fetching Instagram post analytics: ${(err as Error)?.message ?? err}`);
      return [];
    }
  }
}
