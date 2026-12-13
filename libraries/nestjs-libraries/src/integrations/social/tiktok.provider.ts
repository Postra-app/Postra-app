import type { PostImageFormat } from '@gitroom/nestjs-libraries/upload/postable.image';
import { Logger } from '@nestjs/common';
import { hasAiGeneratedMedia } from '@gitroom/nestjs-libraries/integrations/social/ai.media';
import {
  AnalyticsData,
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import dayjs from 'dayjs';
import {
  BadBody,
  ProcessingTimeout,
  SocialAbstract,
  ValidityMedia,
  refreshJson,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { TikTokDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/tiktok.dto';
import { timer } from '@gitroom/helpers/utils/timer';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import { Integration } from '@prisma/client';
import { Rules } from '@gitroom/nestjs-libraries/chat/rules.description.decorator';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import {
  TIKTOK_COMMENT_MAX_LENGTH,
  TIKTOK_COMMENT_SCOPE,
  TiktokBusinessError,
  openTiktokBusinessAccess,
  sealTiktokBusinessAccess,
  tiktokBusinessCreateComment,
  tiktokBusinessNeedsRefresh,
  tiktokBusinessPostLink,
  tiktokBusinessRefresh,
} from '@gitroom/nestjs-libraries/integrations/social/tiktok.business';

// The published post's link. Photo posts (publish ids p_pub_...) live under
// /photo/: TikTok answers 403 for /video/<id> of a photo post (upstream
// 6f79545d). Without a public id yet, the profile.
export const tiktokPostUrl = (
  username: string,
  publishId: string,
  publicPostId?: string
) =>
  !publicPostId
    ? `https://www.tiktok.com/@${username}`
    : `https://www.tiktok.com/@${username}/${
        publishId.indexOf('p_pub_') === 0 ? 'photo' : 'video'
      }/${publicPostId}`;

// TikTok accepts only the redirect URI registered for the app, which is on the
// app's own host, so the redirect follows FRONTEND_URL. TIKTOK_URL is only for
// the TikTok API for Business app, whose registered address can be on another
// host (tiktok.business.ts). Authorize and the token exchange must send the
// same address.
export const tiktokRedirectUri = () => {
  const base = process?.env?.FRONTEND_URL;
  return `${
    base?.indexOf('https') === -1 ? 'https://redirectmeto.com/' : ''
  }${base}/integrations/social/tiktok`;
};

@Rules(
  'TikTok can have one video or one picture or multiple pictures, it cannot be without an attachment'
)
export class TiktokProvider extends SocialAbstract implements SocialProvider {
  private readonly _logger = new Logger(TiktokProvider.name);
  identifier = 'tiktok';
  name = 'TikTok';
  isBetweenSteps = false;
  // developers.tiktok.com, Media Transfer Guide, image restrictions.
  acceptedImages: PostImageFormat[] = ['jpeg', 'webp'];
  // user.info.stats and video.list read the channel's numbers for Analytics
  // and Post Statistics (video.list also covers video/query).
  scopes = [
    'user.info.basic',
    'user.info.profile',
    'user.info.stats',
    'video.list',
    'video.publish',
    'video.upload',
  ];
  // First comment goes through TikTok API for Business, a second
  // authorization the channel's owner turns on (tiktok.business.ts). The
  // channel has this scope in grantedScopes once they did.
  commentScope = TIKTOK_COMMENT_SCOPE;
  override maxConcurrentJob = 300;
  dto = TikTokDto;
  editor = 'normal' as const;
  maxLength() {
    return 2000;
  }
  commentMaxLength() {
    return TIKTOK_COMMENT_MAX_LENGTH;
  }

  override async checkValidity(
    items: Array<ValidityMedia[]>
  ): Promise<string | true> {
    const [firstItems] = items ?? [];
    if ((firstItems?.length ?? 0) === 0) {
      return 'No video / images selected';
    }
    if (
      (firstItems?.length ?? 0) > 1 &&
      firstItems?.some((p) => (p?.path?.indexOf?.('mp4') ?? -1) > -1)
    ) {
      return 'Only pictures are supported when selecting multiple items';
    } else if (
      firstItems?.length !== 1 &&
      (firstItems?.[0]?.path?.indexOf?.('mp4') ?? -1) > -1
    ) {
      return 'You need one media';
    }

    // TikTok fails the whole photo post when a single image is oversized, and
    // the status only says `picture_size_check_failed` without naming it
    // (upstream 96e46cfe).
    if (firstItems?.every((p) => (p?.path?.indexOf?.('mp4') ?? -1) === -1)) {
      const dimensions = await Promise.all(
        firstItems?.map((p) => this.getImageDimensions(p?.path)) ?? []
      );
      const tooBig = dimensions.findIndex(
        (p) => Math.min(p?.width ?? 0, p?.height ?? 0) > 1080
      );
      if (tooBig > -1) {
        return `Image ${tooBig + 1} is ${dimensions[tooBig]?.width}x${
          dimensions[tooBig]?.height
        }, TikTok allows a maximum of 1080px on the shorter side`;
      }
    }
    return true;
  }

  override handleErrors(body: string):
    | {
        type: 'refresh-token' | 'bad-body';
        value: string;
      }
    | undefined {
    // Authentication/Authorization errors - require re-authentication
    if (body.indexOf('access_token_invalid') > -1) {
      return {
        type: 'refresh-token' as const,
        value:
          'Access token invalid, please re-authenticate your TikTok account',
      };
    }

    if (body.indexOf('scope_not_authorized') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'Missing required permissions, please re-authenticate with all scopes',
      };
    }

    if (body.indexOf('scope_permission_missed') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Additional permissions required, please re-authenticate',
      };
    }

    // Rate limiting errors
    if (body.indexOf('rate_limit_exceeded') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'TikTok API rate limit exceeded, please try again later',
      };
    }

    if (body.indexOf('file_format_check_failed') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'File format is invalid, please check video specifications',
      };
    }

    if (body.indexOf('app_version_check_failed') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'In order to use the TikTok upload feature, you have to update your app to the latest version',
      };
    }

    if (body.indexOf('duration_check_failed') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Video duration is invalid, please check video specifications',
      };
    }

    if (body.indexOf('frame_rate_check_failed') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Video frame rate is invalid, please check video specifications',
      };
    }

    if (body.indexOf('video_pull_failed') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Failed to pull video from URL, please check the URL',
      };
    }

    if (body.indexOf('photo_pull_failed') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Failed to pull photo from URL, please check the URL',
      };
    }

    if (body.indexOf('spam_risk_user_banned_from_posting') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'Account banned from posting, please check TikTok account status',
      };
    }

    if (body.indexOf('spam_risk_text') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'TikTok detected potential spam in the post text',
      };
    }

    if (body.indexOf('spam_risk_too_many_posts') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'TikTok says your daily post limit reached, please try again tomorrow',
      };
    }

    if (body.indexOf('spam_risk_too_many_pending_share') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'TikTok limits pending posts to 5 within any 24-hour period. Please check your TikTok inbox in the TikTok mobile app and try again after 24 hours.',
      };
    }

    if (body.indexOf('spam_risk_user_banned_from_posting') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'Account banned from posting, please check TikTok account status',
      };
    }

    if (body.indexOf('spam_risk') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'TikTok detected potential spam',
      };
    }

    if (body.indexOf('reached_active_user_cap') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Daily active user quota reached, please try again later',
      };
    }

    if (
      body.indexOf('unaudited_client_can_only_post_to_private_accounts') > -1
    ) {
      return {
        type: 'bad-body' as const,
        value: 'App not approved for public posting, contact support',
      };
    }

    if (body.indexOf('url_ownership_unverified') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'You have to upload the picture/video to Postra when sending a URL',
      };
    }

    if (body.indexOf('privacy_level_option_mismatch') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Privacy level mismatch, please check privacy settings',
      };
    }

    // Content/Format validation errors
    if (body.indexOf('invalid_file_upload') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Invalid file format or specifications not met',
      };
    }

    if (body.indexOf('invalid_params') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Invalid request parameters, please check content format',
      };
    }

    // Server errors
    if (body.indexOf('internal') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'There is a problem with TikTok servers, please try again later',
      };
    }

    // Generic TikTok API errors
    if (body.indexOf('picture_size_check_failed') > -1) {
      return {
        type: 'bad-body' as const,
        value:
          'Media size not supported by TikTok: images up to 1080px on the shorter side, videos at least 360px on both sides',
      };
    }

    if (body.indexOf('TikTok API error') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'TikTok API error, please try again',
      };
    }

    // Fall back to parent class error handling
    return undefined;
  }

  // How long the access token is good for: what TikTok says, never more than
  // the 23 hours we stored for every token before, and 23 hours when it says
  // nothing. With a fixed 23 hours, a shorter lifetime on TikTok's side
  // would leave analytics reading with a dead token until our own clock ran
  // out, as they refresh by the stored expiry only (upstream #2429).
  static tokenLifetime(expiresIn: unknown) {
    const day = 23 * 60 * 60;
    const said = Number(expiresIn);
    return Number.isFinite(said) && said > 0 ? Math.min(said, day) : day;
  }

  async refreshToken(refreshToken: string): Promise<AuthTokenDetails> {
    const value = {
      client_key: process.env.TIKTOK_CLIENT_ID!,
      client_secret: process.env.TIKTOK_CLIENT_SECRET!,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    };

    const tokens: any = await refreshJson(
      'TikTok',
      await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        method: 'POST',
        body: new URLSearchParams(value).toString(),
      })
    );
    const { access_token, refresh_token, expires_in } = tokens;

    // A refused refresh (revoked, expired, already used) answers with an
    // error and no tokens. Reading the user below then failed with a
    // TypeError, so the log said nothing about why. Name TikTok's error
    // instead; the caller marks the channel for reconnecting either way.
    if (!access_token) {
      throw new Error(
        `TikTok refused the refresh token (${
          String(tokens?.error || 'no access_token').slice(0, 60)
        })`
      );
    }

    // TikTok replaces the refresh token on every refresh and revokes the old
    // one, so from here on the new tokens are the only ones that work. Only
    // they are saved after a refresh; the account is read for the record. A
    // failed read used to throw them away, leaving the channel with a
    // revoked refresh token.
    const info: any = await fetch(
      'https://open.tiktokapis.com/v2/user/info/?fields=open_id,avatar_url,display_name,union_id,username',
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${access_token}`,
        },
      }
    )
      .then((res) => res.json())
      .catch(() => ({}));
    const user = info?.data?.user;
    if (!user?.open_id) {
      console.warn(
        `TikTok did not return the account after a refresh (${String(
          info?.error?.code || 'no user'
        ).slice(0, 60)}); the new tokens are kept`
      );
    }
    const { avatar_url = '', display_name = '', open_id = '', username = '' } =
      user || {};

    return {
      refreshToken: refresh_token,
      expiresIn: TiktokProvider.tokenLifetime(expires_in),
      accessToken: access_token,
      id: open_id.replace(/-/g, ''),
      name: display_name,
      picture: avatar_url || '',
      username: username,
    };
  }

  async generateAuthUrl() {
    const state = makeSecureId(11);

    return {
      url:
        'https://www.tiktok.com/v2/auth/authorize/' +
        `?client_key=${process.env.TIKTOK_CLIENT_ID}` +
        `&redirect_uri=${encodeURIComponent(tiktokRedirectUri())}` +
        `&state=${state}` +
        `&response_type=code` +
        `&scope=${encodeURIComponent(this.scopes.join(','))}`,
      codeVerifier: state,
      state,
    };
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }) {
    const value = {
      client_key: process.env.TIKTOK_CLIENT_ID!,
      client_secret: process.env.TIKTOK_CLIENT_SECRET!,
      code: params.code,
      grant_type: 'authorization_code',
      code_verifier: params.codeVerifier,
      redirect_uri: tiktokRedirectUri(),
    };

    const { access_token, refresh_token, scope, expires_in } = await (
      await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        method: 'POST',
        body: new URLSearchParams(value).toString(),
      })
    ).json();

    this.checkScopes(this.scopes, scope);

    const {
      data: {
        user: { avatar_url, display_name, open_id, username },
      },
    } = await (
      await fetch(
        'https://open.tiktokapis.com/v2/user/info/?fields=open_id,avatar_url,display_name,union_id,username',
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${access_token}`,
          },
        }
      )
    ).json();

    return {
      id: open_id.replace(/-/g, ''),
      name: display_name,
      accessToken: access_token,
      refreshToken: refresh_token,
      expiresIn: TiktokProvider.tokenLifetime(expires_in),
      picture: avatar_url,
      username: username,
    };
  }

  // Through this.fetch, so an expired token (401 access_token_invalid — TikTok
  // tokens live 24 h) raises RefreshToken and the caller refreshes and retries,
  // instead of the composer getting an empty privacy list.
  private async queryCreatorInfo(accessToken: string) {
    const body = await (
      await this.fetch(
        'https://open.tiktokapis.com/v2/post/publish/creator_info/query/',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            Authorization: `Bearer ${accessToken}`,
          },
        },
        'creator info'
      )
    ).json();

    if (body?.error?.code && body.error.code !== 'ok') {
      throw new Error(body.error.message || body.error.code);
    }

    return body?.data ?? {};
  }

  async maxVideoLength(accessToken: string) {
    const { max_video_post_duration_sec } = await this.queryCreatorInfo(
      accessToken
    );

    return {
      maxDurationSeconds: max_video_post_duration_sec,
    };
  }

  // Exposes the creator's TikTok-enforced posting restrictions to the composer.
  // TikTok Content Posting API UX compliance requires the privacy selector to be
  // populated from creator_info (not hardcoded) and the comment/duet/stitch
  // toggles to respect the creator's disabled flags.
  async creatorInfo(accessToken: string) {
    const data = await this.queryCreatorInfo(accessToken);

    return {
      privacyOptions: (data?.privacy_level_options as string[]) ?? [],
      commentDisabled: !!data?.comment_disabled,
      duetDisabled: !!data?.duet_disabled,
      stitchDisabled: !!data?.stitch_disabled,
      maxDurationSeconds: data?.max_video_post_duration_sec,
      nickname: data?.creator_nickname,
      avatarUrl: data?.creator_avatar_url,
    };
  }

  private async uploadedVideoSuccess(
    id: string,
    publishId: string,
    accessToken: string
  ): Promise<{ url: string; id: string }> {
    // Capped under the 10-min activity budget (H1): an unbounded poll used to
    // blow the activity timeout mid-wait and the retry re-published the video.
    for (let attempt = 0; attempt < 48; attempt++) {
      const raw = await (
        await this.fetch(
          'https://open.tiktokapis.com/v2/post/publish/status/fetch/',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json; charset=UTF-8',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({
              publish_id: publishId,
            }),
          },
          '',
          0,
          true
        )
      ).text();
      const { post, publicPostId } = this.parsePublishStatus(raw);

      const { status } = post.data;

      if (status === 'SEND_TO_USER_INBOX') {
        return {
          url: 'https://www.tiktok.com/messages?lang=en',
          id: 'missing',
        };
      }

      if (status === 'PUBLISH_COMPLETE') {
        // The public id only shows up once moderation approves the post -
        // until then the publish id and the profile (resolveReleaseId fixes
        // both later).
        return {
          url: tiktokPostUrl(id, publishId, publicPostId),
          id: publicPostId || publishId,
        };
      }

      if (status === 'FAILED') {
        const handleError = this.handleErrors(JSON.stringify(post));
        throw new BadBody(
          'titok-error-upload',
          JSON.stringify(post),
          Buffer.from(JSON.stringify(post)),
          handleError?.value || ''
        );
      }

      await timer(10000);
    }

    throw new ProcessingTimeout('tiktok');
  }

  // TikTok answers publicaly_available_post_id as an int64, which JSON.parse
  // rounds past 2^53 - take the digits from the raw body (upstream 634c6da1).
  private parsePublishStatus(raw: string) {
    const [, publicPostId] =
      raw.match(/"publicaly_available_post_id"\s*:\s*\[\s*"?(\d+)/) || [];

    return { post: JSON.parse(raw), publicPostId };
  }

  private postingMethod(
    method: TikTokDto['content_posting_method'],
    isPhoto: boolean
  ): string {
    switch (method) {
      case 'UPLOAD':
        return isPhoto ? '/content/init/' : '/inbox/video/init/';
      case 'DIRECT_POST':
      default:
        return isPhoto ? '/content/init/' : '/video/init/';
    }
  }

  private buildTikokPostInfoBody(firstPost: PostDetails<TikTokDto>) {
    const isPhoto = !hasExtension(firstPost?.media?.[0]?.path, 'mp4');
    const method = firstPost?.settings?.content_posting_method;

    if (method === 'DIRECT_POST') {
      return {
        post_info: {
          ...(isPhoto && firstPost.settings.title
            ? { title: firstPost.settings.title.slice(0, 90) }
            : {}),
          ...(!isPhoto && firstPost.message
            ? { title: firstPost.message }
            : {}),
          ...(isPhoto ? { description: firstPost.message } : {}),
          privacy_level:
            firstPost.settings.privacy_level || 'PUBLIC_TO_EVERYONE',
          ...(isPhoto
            ? {}
            : { disable_duet: !firstPost.settings.duet || false }),
          disable_comment: !firstPost.settings.comment || false,
          ...(isPhoto
            ? {}
            : { disable_stitch: !firstPost.settings.stitch || false }),
          ...(isPhoto
            ? {}
            : {
                // TikTok requires AI-generated content to be labelled. The
                // user's own switch stands, and media we generated declares
                // itself — TikTok cannot detect it, because our renders strip
                // the C2PA marker the model embeds.
                is_aigc:
                  firstPost.settings.video_made_with_ai ||
                  hasAiGeneratedMedia(firstPost),
              }),
          brand_content_toggle:
            firstPost.settings.brand_content_toggle || false,
          brand_organic_toggle:
            firstPost.settings.brand_organic_toggle || false,
          ...(isPhoto
            ? {
                auto_add_music: firstPost.settings.autoAddMusic === 'yes',
              }
            : {}),
          // The cover frame belongs here: TikTok's Direct Post reference
          // lists video_cover_timestamp_ms under post_info. Sent in
          // source_info it was ignored and the cover was always the first
          // frame (upstream #1450).
          ...(!isPhoto && firstPost?.media?.[0]?.thumbnailTimestamp
            ? {
                video_cover_timestamp_ms:
                  firstPost.media[0].thumbnailTimestamp,
              }
            : {}),
        },
      };
    }

    return {
      post_info: {
        ...(isPhoto && firstPost.settings.title
          ? { title: firstPost.settings.title }
          : {}),
        ...(!isPhoto && firstPost.message ? { title: firstPost.message } : {}),
        ...(isPhoto ? { description: firstPost.message } : {}),
      },
    };
  }

  private buildTikokSourceInfoBody(firstPost: PostDetails<TikTokDto>) {
    const isPhoto = !hasExtension(firstPost?.media?.[0]?.path, 'mp4');

    if (isPhoto) {
      return {
        post_mode:
          firstPost?.settings?.content_posting_method === 'DIRECT_POST'
            ? 'DIRECT_POST'
            : 'MEDIA_UPLOAD',
        media_type: 'PHOTO',
        source_info: {
          source: 'PULL_FROM_URL',
          photo_cover_index: 0,
          photo_images: firstPost.media?.map((p) => p.path),
        },
      };
    }

    return {
      source_info: {
        source: 'PULL_FROM_URL',
        video_url: firstPost?.media?.[0]?.path!,
        // Direct Post takes the cover frame in post_info (above).
        ...(firstPost?.settings?.content_posting_method !== 'DIRECT_POST' &&
        firstPost?.media?.[0]?.thumbnailTimestamp!
          ? {
              video_cover_timestamp_ms:
                firstPost?.media?.[0]?.thumbnailTimestamp!,
            }
          : {}),
      },
    };
  }

  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails<TikTokDto>[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [firstPost] = postDetails;
    const isPhoto = !hasExtension(firstPost?.media?.[0]?.path, 'mp4');

    const {
      data: { publish_id },
    } = await (
      await this.fetch(
        `https://open.tiktokapis.com/v2/post/publish${this.postingMethod(
          firstPost.settings.content_posting_method,
          !hasExtension(firstPost?.media?.[0]?.path, 'mp4')
        )}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            ...this.buildTikokPostInfoBody(firstPost),
            ...this.buildTikokSourceInfoBody(firstPost),
          }),
        }
      )
    ).json();

    const { url, id: videoId } = await this.uploadedVideoSuccess(
      integration.profile!,
      publish_id,
      accessToken
    );

    return [
      {
        id: firstPost.id,
        releaseURL: url,
        postId: String(videoId),
        status: 'success',
      },
    ];
  }

  // How long to wait for TikTok to give a new post its public id (its review
  // of the post), in tries 10 seconds apart. Kept well under the activity's
  // time limit.
  static commentWaitTries = 18;

  // The access for comments, renewed when its one-day token is about to run
  // out. The caller stores the answer (it is the new customInstanceDetails).
  async refreshCommentAccess(integration: Integration) {
    const access = openTiktokBusinessAccess(integration.customInstanceDetails);
    if (!access || !tiktokBusinessNeedsRefresh(access)) {
      return undefined;
    }
    return sealTiktokBusinessAccess(await tiktokBusinessRefresh(access));
  }

  async comment(
    id: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [commentPost] = postDetails;
    const access = openTiktokBusinessAccess(integration.customInstanceDetails);
    if (!access) {
      throw new BadBody(
        'tiktok-comment',
        'no access for comments',
        Buffer.from(''),
        'First comment is not turned on for this TikTok channel. Open the channel menu and choose "Enable first comment".'
      );
    }

    const text = String(commentPost?.message || '').trim();
    if (!text) {
      throw new BadBody(
        'tiktok-comment',
        'empty comment',
        Buffer.from(''),
        'A TikTok comment needs text.'
      );
    }
    if (text.length > TIKTOK_COMMENT_MAX_LENGTH) {
      throw new BadBody(
        'tiktok-comment',
        'comment too long',
        Buffer.from(''),
        `A TikTok comment can have up to ${TIKTOK_COMMENT_MAX_LENGTH} characters.`
      );
    }

    // A post that TikTok was still reviewing when it was published has its
    // publish id, not its public id, and only a public post takes a comment.
    let videoId = postId;
    for (
      let attempt = 0;
      videoId.indexOf('_pub_') > -1 && attempt < TiktokProvider.commentWaitTries;
      attempt++
    ) {
      const resolved = await this.resolveReleaseId(
        accessToken,
        postId,
        integration
      );
      if (resolved?.postId) {
        videoId = resolved.postId;
        break;
      }
      await timer(10000);
    }
    if (!/^\d+$/.test(videoId)) {
      throw new BadBody(
        'tiktok-comment',
        `no public post id for ${postId}`,
        Buffer.from(''),
        'TikTok has not made this post public, so the comment could not be added. A post seen only by you or your followers, a post sent to your TikTok inbox and a post still in review take no comment from an app.'
      );
    }

    let commentId: string;
    try {
      commentId = await tiktokBusinessCreateComment(access, videoId, text);
    } catch (err) {
      throw new BadBody(
        'tiktok-comment',
        (err as Error)?.message || 'comment refused',
        Buffer.from(''),
        err instanceof TiktokBusinessError
          ? err.message
          : 'TikTok did not accept the comment.'
      );
    }

    // The post's own link; without it the one built from its public id.
    const link =
      (await tiktokBusinessPostLink(access, videoId).catch(
        (): undefined => undefined
      )) || tiktokPostUrl(integration.profile!, postId, videoId);

    return [
      {
        id: commentPost.id,
        postId: commentId,
        releaseURL: link,
        status: 'success',
        // The post went out with its publish id and the profile as its link;
        // it takes the public id the comment waited for.
        ...(videoId !== postId
          ? { parentRelease: { postId: videoId, releaseURL: link } }
          : {}),
      },
    ];
  }

  async analytics(
    id: string,
    accessToken: string,
    date: number
  ): Promise<AnalyticsData[]> {
    const today = dayjs().format('YYYY-MM-DD');

    try {
      // Get user stats (follower_count, following_count, likes_count, video_count)
      const userStatsResponse = await fetch(
        'https://open.tiktokapis.com/v2/user/info/?fields=follower_count,following_count,likes_count,video_count',
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        }
      );

      const userStatsData = await userStatsResponse.json();
      const userStats = userStatsData?.data?.user;

      const result: AnalyticsData[] = [];

      if (userStats) {
        if (userStats.follower_count !== undefined) {
          result.push({
            label: 'Followers',
            percentageChange: 0,
            data: [{ total: String(userStats.follower_count), date: today }],
          });
        }

        if (userStats.following_count !== undefined) {
          result.push({
            label: 'Following',
            percentageChange: 0,
            data: [{ total: String(userStats.following_count), date: today }],
          });
        }

        if (userStats.likes_count !== undefined) {
          result.push({
            label: 'Total Likes',
            percentageChange: 0,
            data: [{ total: String(userStats.likes_count), date: today }],
          });
        }

        if (userStats.video_count !== undefined) {
          result.push({
            label: 'Videos',
            percentageChange: 0,
            data: [{ total: String(userStats.video_count), date: today }],
          });
        }
      }

      // Get recent videos and aggregate their stats
      const videoListResponse = await fetch(
        'https://open.tiktokapis.com/v2/video/list/?fields=id',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ max_count: 20 }),
        }
      );

      const videoListData = await videoListResponse.json();
      const videos = videoListData?.data?.videos;

      if (videos && videos.length > 0) {
        const videoIds = videos.map((v: { id: string }) => v.id);

        // Query video details to get engagement metrics
        const videoQueryResponse = await fetch(
          'https://open.tiktokapis.com/v2/video/query/?fields=id,like_count,comment_count,share_count,view_count',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({
              filters: { video_ids: videoIds },
            }),
          }
        );

        const videoQueryData = await videoQueryResponse.json();
        const videoDetails = videoQueryData?.data?.videos;

        if (videoDetails && videoDetails.length > 0) {
          let totalViews = 0;
          let totalLikes = 0;
          let totalComments = 0;
          let totalShares = 0;

          for (const video of videoDetails) {
            totalViews += video.view_count || 0;
            totalLikes += video.like_count || 0;
            totalComments += video.comment_count || 0;
            totalShares += video.share_count || 0;
          }

          result.push({
            label: 'Views',
            percentageChange: 0,
            data: [{ total: String(totalViews), date: today }],
          });

          result.push({
            label: 'Recent Likes',
            percentageChange: 0,
            data: [{ total: String(totalLikes), date: today }],
          });

          result.push({
            label: 'Recent Comments',
            percentageChange: 0,
            data: [{ total: String(totalComments), date: today }],
          });

          result.push({
            label: 'Recent Shares',
            percentageChange: 0,
            data: [{ total: String(totalShares), date: today }],
          });
        }
      }

      if (!result.length) {
        // A channel connected before it had user.info.stats and video.list
        // gets nothing until it is reconnected.
        this._logger.warn(
          `[analytics:tiktok] no metrics for ${id} - user/info error: ${
            userStatsData?.error?.code ?? 'none'
          }`
        );
      }
      return result;
    } catch (err) {
      this._logger.warn(`[analytics:tiktok] failed for ${id}: ${(err as Error)?.message ?? err}`);
      return [];
    }
  }

  async missing(
    id: string,
    accessToken: string
  ): Promise<{ id: string; url: string }[]> {
    try {
      const videoListResponse = await this.fetch(
        'https://open.tiktokapis.com/v2/video/list/?fields=id,cover_image_url,title',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ max_count: 20 }),
        }
      );

      const videoListData = await videoListResponse.json();
      const videos = videoListData?.data?.videos;

      if (!videos || videos.length === 0) {
        return [];
      }

      return videos.map((v: { id: string; cover_image_url: string }) => ({
        id: String(v.id),
        url: v.cover_image_url,
      }));
    } catch (err) {
      this._logger.warn(`Error fetching TikTok missing content: ${(err as Error)?.message ?? err}`);
      return [];
    }
  }

  // Posts published before moderation finished keep their publish id
  // (v_pub_url~... / v_pub_file~... / p_pub_url~...) as releaseId - resolve it
  // to the public post id and link (upstream bcbc1195, da7f7a18, 4637a519).
  async resolveReleaseId(
    accessToken: string,
    releaseId: string,
    integration: Integration
  ) {
    if (releaseId.indexOf('_pub_') === -1) {
      return undefined;
    }

    const { publicPostId } = this.parsePublishStatus(
      await (
        await fetch(
          'https://open.tiktokapis.com/v2/post/publish/status/fetch/',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json; charset=UTF-8',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({
              publish_id: releaseId,
            }),
          }
        )
      ).text()
    );

    if (!publicPostId) {
      return undefined;
    }

    return {
      postId: publicPostId,
      releaseURL: tiktokPostUrl(integration.profile!, releaseId, publicPostId),
    };
  }

  async postAnalytics(
    integrationId: string,
    accessToken: string,
    postId: string,
    fromDate: number
  ): Promise<AnalyticsData[]> {
    const today = dayjs().format('YYYY-MM-DD');

    try {
      // Query video details using the video ID
      const response = await fetch(
        'https://open.tiktokapis.com/v2/video/query/?fields=id,like_count,comment_count,share_count,view_count',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            filters: {
              video_ids: [postId],
            },
          }),
        }
      );

      const data = await response.json();
      const video = data?.data?.videos?.[0];

      if (!video) {
        return [];
      }

      const result: AnalyticsData[] = [];

      if (video.view_count !== undefined) {
        result.push({
          label: 'Views',
          percentageChange: 0,
          data: [{ total: String(video.view_count), date: today }],
        });
      }

      if (video.like_count !== undefined) {
        result.push({
          label: 'Likes',
          percentageChange: 0,
          data: [{ total: String(video.like_count), date: today }],
        });
      }

      if (video.comment_count !== undefined) {
        result.push({
          label: 'Comments',
          percentageChange: 0,
          data: [{ total: String(video.comment_count), date: today }],
        });
      }

      if (video.share_count !== undefined) {
        result.push({
          label: 'Shares',
          percentageChange: 0,
          data: [{ total: String(video.share_count), date: today }],
        });
      }

      return result;
    } catch (err) {
      this._logger.warn(`Error fetching TikTok post analytics: ${(err as Error)?.message ?? err}`);
      return [];
    }
  }
}
