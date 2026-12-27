import {
  PostImageFormat,
  PostImageLimit,
} from '@gitroom/nestjs-libraries/upload/postable.image';
import { Logger } from '@nestjs/common';
import { TweetV2, TwitterApi } from 'twitter-api-v2';
import { createHmac, randomBytes } from 'crypto';
import {
  AnalyticsData,
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { lookup } from 'mime-types';
import sharp from 'sharp';
import { readOrFetch } from '@gitroom/helpers/utils/read.or.fetch';
import {
  mediaRange,
  MediaRangeUnsupported,
  mediaSize,
} from '@gitroom/nestjs-libraries/media/media.range';
import {
  BadBody,
  ProcessingTimeout,
  SocialAbstract,
  ValidityMedia,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { Plug } from '@gitroom/helpers/decorators/plug.decorator';
import { Integration } from '@prisma/client';
import { timer } from '@gitroom/helpers/utils/timer';
import { PostPlug } from '@gitroom/helpers/decorators/post.plug';
import dayjs from 'dayjs';
import { uniqBy } from 'lodash';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import { stripLinks as removeLinks } from '@gitroom/helpers/utils/strip.links';
import { XDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/x.dto';
import { Rules } from '@gitroom/nestjs-libraries/chat/rules.description.decorator';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import { markPublishing } from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';

// A media upload that X answered with "too many requests" or a passing
// server error is tried again, up to three more times, waiting a little
// longer each time (upstream d67137b64). twitter-api-v2 puts the HTTP status
// in `code` and sets `rateLimitError` on a 429.
const TRANSIENT_UPLOAD_CODES = [429, 500, 502, 503, 504];
export const uploadWithRetry = async <T>(
  upload: () => Promise<T>,
  wait: (ms: number) => Promise<unknown> = timer,
  attempt = 0
): Promise<T> => {
  try {
    return await upload();
  } catch (err: any) {
    if (
      attempt <= 2 &&
      (err?.rateLimitError || TRANSIENT_UPLOAD_CODES.includes(err?.code))
    ) {
      await wait(5000 * (attempt + 1));
      return uploadWithRetry(upload, wait, attempt + 1);
    }
    throw err;
  }
};

// One APPEND per megabyte, as client.v2.uploadMedia does.
const X_PART = 1024 * 1024;
// X's own STATUS hints for a long video add up to a few minutes; past this
// the post is reported, not retried.
const X_PROCESSING_BUDGET_MS = 8 * 60 * 1000;

@Rules(
  `X can have maximum 4 pictures, or maximum one video, it can also be without attachments ${
    process.env.STRIP_LINKS_FROM_X_POSTS
      ? 'do not add links, they will be stripped from the post'
      : ''
  }`
)
export class XProvider extends SocialAbstract implements SocialProvider {
  private readonly _logger = new Logger(XProvider.name);
  identifier = 'x';
  name = 'X';
  isBetweenSteps = false;
  scopes = [] as string[];
  stripLinks = () => !!process.env.STRIP_LINKS_FROM_X_POSTS;
  override maxConcurrentJob = 1; // X has strict rate limits (300 posts per 3 hours)
  toolTip =
    'You will be logged in into your current account, if you would like a different account, change it first on X';

  editor = 'normal' as const;
  acceptedImages: PostImageFormat[] = ['jpeg', 'png', 'gif', 'webp'];
  // Media best practices: a photo up to 5 MB. 4096 is the largest X shows.
  maxImageSize: PostImageLimit = {
    longerSide: 4096,
    bytes: 5 * 1024 * 1024,
  };
  dto = XDto;

  // Neither X provider had a media check, so a post the platform refuses
  // was scheduled without a word and failed at publish time.
  override async checkValidity(
    posts: Array<ValidityMedia[]>
  ): Promise<string | true> {
    const isVideoOrGif = (m: ValidityMedia) =>
      ['mp4', 'mov', 'gif'].some((ext) => hasExtension(m?.path, ext));
    for (const media of posts || []) {
      const items = media || [];
      if (items.length > 1 && items.some(isVideoOrGif)) {
        return 'X allows one video or GIF per post, without other media.';
      }
      if (items.length > 4) {
        return 'X allows up to 4 images per post.';
      }
    }
    return true;
  }

  maxLength(additionalSettings?: any) {
    // Accepts either the parsed additionalSettings array (from validation) or a
    // plain boolean (legacy callers). "Verified" => premium => higher limit.
    const isTwitterPremium = Array.isArray(additionalSettings)
      ? !!additionalSettings.find((p: any) => p?.title === 'Verified')?.value
      : !!additionalSettings;
    return isTwitterPremium ? 4000 : 280;
  }

  override handleErrors(body: string):
    | {
        type: 'refresh-token' | 'bad-body' | 'retry';
        value: string;
      }
    | undefined {
    if (body.includes('You are not permitted to perform this action')) {
      return {
        type: 'bad-body',
        value:
          'There is a problem posting, please edit your post and check character count and media attachments',
      };
    }
    if (body.includes('Service Unavailable')) {
      return {
        type: 'retry',
        value: 'X is currently unavailable, please try again later',
      };
    }
    if (body.includes('Too Many Requests')) {
      return {
        type: 'retry',
        value: 'X rate limit reached, please try again later',
      };
    }
    if (body.includes('maximum of one cashtag')) {
      return {
        type: 'bad-body',
        value: 'There can be maximum of one cashtag ($SYMBOL) per post',
      };
    }
    if (body.includes('maximum of 4 items')) {
      return {
        type: 'bad-body',
        value: 'There must be a maximum of 4 items per post',
      };
    }
    if (body.includes('Unsupported Authentication')) {
      return {
        type: 'refresh-token',
        value: 'X authentication has expired, please reconnect your account',
      };
    }

    if (body.includes('You are not allowed to create a Tweet')) {
      return {
        type: 'bad-body',
        value: 'You are not allowed to create a post with duplicate content',
      }
    }

    if (body.includes('usage-capped')) {
      return {
        type: 'bad-body',
        value: 'Posting failed - capped reached. Please try again later',
      };
    }

    if (body.includes('user-suspended')) {
      return {
        type: 'bad-body',
        value:
          'Your X account has been suspended, please reconnect with another account',
      };
    }
    if (body.includes('duplicate-rules')) {
      return {
        type: 'bad-body',
        value:
          'You have already posted this post, please wait before posting again',
      };
    }
    if (body.includes('Your account is not permitted to access this feature')) {
      return {
        type: 'bad-body',
        value:
          'X blocked your request',
      };
    }
    if (body.includes('The Tweet contains an invalid URL.')) {
      return {
        type: 'bad-body',
        value: 'The Tweet contains a URL that is not allowed on X',
      };
    }
    if (
      body.includes(
        'This user is not allowed to post a video longer than 2 minutes'
      )
    ) {
      return {
        type: 'bad-body',
        value:
          'The video you are trying to post is longer than 2 minutes, which is not allowed for this account',
      };
    }
    if (body.includes('"title":"Unauthorized"')) {
      return {
        type: 'refresh-token',
        value: 'X rejected the connected account, please reconnect your account',
      };
    }
    if (
      body.includes(
        'This user is not allowed to post a video longer than 10 minutes'
      )
    ) {
      return {
        type: 'bad-body',
        value:
          'The video you are trying to post is longer than 10 minutes, which is not allowed for this account',
      };
    }
    if (body.includes('Your account is temporarily locked')) {
      return {
        type: 'bad-body',
        value:
          'Your X account is temporarily locked, log in to x.com to unlock it and then try again',
      };
    }
    if (body.includes('Crypto addresses are prohibited')) {
      return {
        type: 'bad-body',
        value:
          'X does not allow crypto addresses in posts for the first 7 days after connecting the account',
      };
    }
    if (body.includes('Your media IDs are invalid')) {
      return {
        type: 'bad-body',
        value:
          'X rejected the attached media, please re-upload the media and try again',
      };
    }
    if (body.includes('not authorized to create or publish articles')) {
      return {
        type: 'bad-body',
        value: 'Publishing articles on X requires an X Premium subscription',
      };
    }
    if (body.includes('Please include either text or media in your Tweet')) {
      return {
        type: 'bad-body',
        value:
          'One of the posts in this thread has no text or media, please add some text or remove it',
      };
    }
    return undefined;
  }

  @Plug({
    identifier: 'x-autoRepostPost',
    title: 'Auto Repost Posts',
    disabled: !!process.env.DISABLE_X_ANALYTICS,
    description:
      'When a post reaches a set number of likes, repost it so more people see it',
    runEveryMilliseconds: 21600000,
    totalRuns: 3,
    fields: [
      {
        name: 'likesAmount',
        type: 'number',
        placeholder: 'Number of likes',
        description: 'The number of likes that triggers the repost',
        validation: /^\d+$/,
      },
    ],
  })
  async autoRepostPost(
    integration: Integration,
    id: string,
    fields: { likesAmount: string }
  ) {
    // @ts-ignore
    // eslint-disable-next-line prefer-rest-params
    const [accessTokenSplit, accessSecretSplit] = integration.token.split(':');
    const client = new TwitterApi({
      appKey: process.env.X_API_KEY!,
      appSecret: process.env.X_API_SECRET!,
      accessToken: accessTokenSplit,
      accessSecret: accessSecretSplit,
    });

    if ((await this.likeCount(client, id)) >= +fields.likesAmount) {
      await timer(2000);
      // From here the platform may receive it (temporal.heartbeat.ts).
      markPublishing(`${this.identifier} plug`);
      await client.v2.retweet(integration.internalId, id);
      return true;
    }

    return false;
  }

  // The post's full like count. liking_users pages users 100 at a time, and
  // its result_count is the users on that page, so a threshold over 100
  // never fired.
  private async likeCount(client: TwitterApi, id: string) {
    const tweet = await client.v2.singleTweet(id, {
      'tweet.fields': ['public_metrics'],
    });
    return tweet?.data?.public_metrics?.like_count ?? 0;
  }

  @PostPlug({
    identifier: 'x-repost-post-users',
    title: 'Add Re-posters',
    description: 'Add accounts to repost your post',
    pickIntegration: ['x'],
    fields: [],
  })
  async repostPostUsers(
    integration: Integration,
    originalIntegration: Integration,
    postId: string,
    information: any
  ) {
    const [accessTokenSplit, accessSecretSplit] = integration.token.split(':');
    const client = new TwitterApi({
      appKey: process.env.X_API_KEY!,
      appSecret: process.env.X_API_SECRET!,
      accessToken: accessTokenSplit,
      accessSecret: accessSecretSplit,
    });

    const {
      data: { id },
    } = await client.v2.me();

    try {
      // From here the platform may receive it (temporal.heartbeat.ts).
      markPublishing(`${this.identifier} plug`);
      await client.v2.retweet(id, postId);
    } catch (err) {
      /** nothing **/
    }
  }

  @Plug({
    identifier: 'x-autoPlugPost',
    title: 'Auto plug post',
    disabled: !!process.env.DISABLE_X_ANALYTICS,
    description:
      'When a post reaches a set number of likes, add a reply to it with your promotion',
    runEveryMilliseconds: 21600000,
    totalRuns: 3,
    fields: [
      {
        name: 'likesAmount',
        type: 'number',
        placeholder: 'Number of likes',
        description: 'The number of likes that triggers the reply',
        validation: /^\d+$/,
      },
      {
        name: 'post',
        type: 'richtext',
        placeholder: 'Reply text',
        description: 'The reply Postra adds under the post',
        validation: /^[\s\S]{3,}$/g,
      },
    ],
  })
  async autoPlugPost(
    integration: Integration,
    id: string,
    fields: { likesAmount: string; post: string }
  ) {
    // @ts-ignore
    // eslint-disable-next-line prefer-rest-params
    const [accessTokenSplit, accessSecretSplit] = integration.token.split(':');
    const client = new TwitterApi({
      appKey: process.env.X_API_KEY!,
      appSecret: process.env.X_API_SECRET!,
      accessToken: accessTokenSplit,
      accessSecret: accessSecretSplit,
    });

    if ((await this.likeCount(client, id)) >= +fields.likesAmount) {
      await timer(2000);
      // From here the platform may receive it (temporal.heartbeat.ts).
      markPublishing(`${this.identifier} plug`);

      const plugText = stripHtmlValidation('normal', fields.post, true);
      await client.v2.tweet({
        text: this.stripLinks() ? removeLinks(plugText) : plugText,
        reply: { in_reply_to_tweet_id: id },
      });
      return true;
    }

    return false;
  }

  async refreshToken(): Promise<AuthTokenDetails> {
    return {
      id: '',
      name: '',
      accessToken: '',
      refreshToken: '',
      expiresIn: 0,
      picture: '',
      username: '',
    };
  }

  async generateAuthUrl() {
    const client = new TwitterApi({
      appKey: process.env.X_API_KEY!,
      appSecret: process.env.X_API_SECRET!,
    });
    const { url, oauth_token, oauth_token_secret } =
      await client.generateAuthLink(
        (process.env.X_URL || process.env.FRONTEND_URL) +
          `/integrations/social/x`,
        {
          authAccessType: 'write',
          linkMode: 'authenticate',
          forceLogin: false,
        }
      );
    return {
      url,
      codeVerifier: oauth_token + ':' + oauth_token_secret,
      state: oauth_token,
    };
  }

  async authenticate(params: { code: string; codeVerifier: string }) {
    const { code, codeVerifier } = params;
    const [oauth_token, oauth_token_secret] = codeVerifier.split(':');

    const startingClient = new TwitterApi({
      appKey: process.env.X_API_KEY!,
      appSecret: process.env.X_API_SECRET!,
      accessToken: oauth_token,
      accessSecret: oauth_token_secret,
    });

    const { accessToken, client, accessSecret } = await startingClient.login(
      code
    );

    const {
      data: { username, verified, profile_image_url, name, id },
    } = await client.v2.me({
      'user.fields': [
        'username',
        'verified',
        'verified_type',
        'profile_image_url',
        'name',
      ],
    });

    return {
      id: String(id),
      accessToken: accessToken + ':' + accessSecret,
      name,
      refreshToken: '',
      expiresIn: 999999999,
      // X hands out the 48×48 "_normal" variant; the same URL without the
      // suffix size serves 400×400, sharp in the channel list and composer.
      picture: (profile_image_url || '').replace('_normal.', '_400x400.'),
      username,
      additionalSettings: [
        {
          title: 'Verified',
          description: 'Is this a verified user? (Premium)',
          type: 'checkbox' as const,
          value: verified,
        },
      ],
    };
  }

  private async getClient(accessToken: string) {
    const [accessTokenSplit, accessSecretSplit] = accessToken.split(':');
    return new TwitterApi({
      appKey: process.env.X_API_KEY!,
      appSecret: process.env.X_API_SECRET!,
      accessToken: accessTokenSplit,
      accessSecret: accessSecretSplit,
    });
  }

  private signOAuth1(
    method: string,
    url: string,
    accessToken: string,
    accessSecret: string
  ): string {
    const pct = (s: string) =>
      encodeURIComponent(s)
        .replace(/!/g, '%21')
        .replace(/\*/g, '%2A')
        .replace(/'/g, '%27')
        .replace(/\(/g, '%28')
        .replace(/\)/g, '%29');

    const params: Record<string, string> = {
      oauth_consumer_key: process.env.X_API_KEY!,
      oauth_nonce: randomBytes(16).toString('hex'),
      oauth_signature_method: 'HMAC-SHA1',
      oauth_timestamp: String(Math.floor(Date.now() / 1000)),
      oauth_token: accessToken,
      oauth_version: '1.0',
    };

    const paramString = Object.keys(params)
      .sort()
      .map((k) => `${pct(k)}=${pct(params[k])}`)
      .join('&');

    const baseString = [
      method.toUpperCase(),
      pct(url.split('?')[0]),
      pct(paramString),
    ].join('&');

    const signingKey = `${pct(process.env.X_API_SECRET!)}&${pct(accessSecret)}`;
    params.oauth_signature = createHmac('sha1', signingKey)
      .update(baseString)
      .digest('base64');

    return (
      'OAuth ' +
      Object.keys(params)
        .sort()
        .map((k) => `${pct(k)}="${pct(params[k])}"`)
        .join(', ')
    );
  }

  // client.v2.uploadMedia's INIT / APPEND / FINALIZE, but each 1 MB part is
  // read from media storage right before its APPEND: the whole video was
  // downloaded into memory first, up to 1 GB per post (upstream 5e82d460).
  async uploadVideoInParts(client: TwitterApi, path: string) {
    const size = await mediaSize(path);
    const init = await client.v2.post<{ data: { id: string } }>(
      'media/upload/initialize',
      {
        media_type: lookup(path) || 'video/mp4',
        total_bytes: size,
        media_category: 'tweet_video',
      }
    );
    const mediaId = init.data.id;

    for (let start = 0, index = 0; start < size; start += X_PART, index++) {
      const end = Math.min(start + X_PART, size) - 1;
      await client.v2.post(
        `media/upload/${mediaId}/append`,
        { segment_index: index, media: await this.videoPart(path, start, end) },
        { forceBodyMode: 'form-data' }
      );
    }

    const finalize = await client.v2.post<{
      data: { processing_info?: object };
    }>(`media/upload/${mediaId}/finalize`);
    if (finalize.data?.processing_info) {
      await this.waitForVideoProcessing(client, mediaId);
    }
    return mediaId;
  }

  private async videoPart(path: string, start: number, end: number) {
    try {
      return await mediaRange(path, start, end);
    } catch (e) {
      // Storage without range support fails every time: say so, do not retry.
      if (e instanceof MediaRangeUnsupported) {
        throw new BadBody('x-error-upload', '{}', '{}', e.message);
      }
      throw e;
    }
  }

  // The library's STATUS poll, iterative and capped: an unbounded poll ran
  // the activity out of time, and its retry published again (H1).
  private async waitForVideoProcessing(client: TwitterApi, mediaId: string) {
    let waited = 0;
    while (waited < X_PROCESSING_BUDGET_MS) {
      const response = await client.v2.get<{
        data: {
          processing_info?: {
            state: string;
            check_after_secs?: number;
            error?: { message?: string };
          };
        };
      }>('media/upload', { command: 'STATUS', media_id: mediaId });
      const info = response.data?.processing_info;
      if (!info || info.state === 'succeeded') {
        return;
      }
      if (info.state === 'failed') {
        throw new BadBody(
          'x-error-upload',
          JSON.stringify(response.data),
          '{}',
          `X could not process the video: ${info.error?.message || 'unknown error'}`
        );
      }
      const wait = Math.max(1, info.check_after_secs || 1) * 1000;
      await timer(wait);
      waited += wait;
    }
    throw new ProcessingTimeout('x');
  }

  /**
   * A photo goes to X as it is stored: updateMedia has already made it fit. It
   * used to be sent as a GIF, which keeps 256 colours of it. Only an animated
   * GIF is made narrower, frame by frame.
   */
  private async imageForX(path: string): Promise<Buffer> {
    const file = Buffer.from(await readOrFetch(path));
    if (lookup(path) !== 'image/gif') return file;
    return sharp(file, { animated: true, limitInputPixels: 100_000_000 })
      .resize({ width: 1000, withoutEnlargement: true })
      .gif()
      .toBuffer();
  }

  private async uploadMedia(
    client: TwitterApi,
    postDetails: PostDetails<any>[]
  ) {
    return (
      await Promise.all(
        postDetails.flatMap((p) =>
          p?.media?.flatMap(async (m) => {
            return {
              id: await this.runInConcurrent(
                () =>
                  uploadWithRetry(async () =>
                    hasExtension(m.path, 'mp4')
                      ? this.uploadVideoInParts(client, m.path)
                      : client.v2.uploadMedia(await this.imageForX(m.path), {
                          media_type: (lookup(m.path) || '') as any,
                        })
                  ),
                true
              ),
              postId: p.id,
            };
          })
        )
      )
    ).reduce((acc, val) => {
      if (!val?.id) {
        return acc;
      }

      acc[val.postId] = acc[val.postId] || [];
      acc[val.postId].push(val.id);

      return acc;
    }, {} as Record<string, string[]>);
  }

  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails<{
      active_thread_finisher: boolean;
      thread_finisher: string;
      community?: string;
      who_can_reply_post:
        | 'everyone'
        | 'following'
        | 'mentionedUsers'
        | 'subscribers'
        | 'verified';
      made_with_ai?: boolean;
      paid_partnership?: boolean;
    }>[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [accessTokenSplit, accessSecretSplit] = accessToken.split(':');
    const client = await this.getClient(accessToken);

    const [firstPost] = postDetails;

    // upload media for the first post
    const uploadAll = await this.uploadMedia(client, [firstPost]);

    const media_ids = (uploadAll[firstPost.id] || []).filter((f) => f);

    const tweetUrl = 'https://api.x.com/2/tweets';
    const tweetBody = {
      ...(!firstPost?.settings?.who_can_reply_post ||
      firstPost?.settings?.who_can_reply_post === 'everyone'
        ? {}
        : {
            reply_settings: firstPost?.settings?.who_can_reply_post,
          }),
      ...(firstPost?.settings?.community
        ? {
            share_with_followers: true,
            community_id:
              firstPost?.settings?.community?.split('/').pop() || '',
          }
        : {}),
      text: this.stripLinks()
        ? removeLinks(firstPost.message)
        : firstPost.message,
      ...(media_ids.length ? { media: { media_ids } } : {}),
      made_with_ai: !!firstPost?.settings?.made_with_ai,
      paid_partnership: !!firstPost?.settings?.paid_partnership,
    };

    const tweetResponse = await this.fetch(tweetUrl, {
      method: 'POST',
      headers: {
        Authorization: this.signOAuth1(
          'POST',
          tweetUrl,
          accessTokenSplit,
          accessSecretSplit
        ),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(tweetBody),
    });
    const { data } = (await tweetResponse.json()) as {
      data: { id: string };
    };

    return [
      {
        postId: data.id,
        id: firstPost.id,
        releaseURL: `https://twitter.com/${integration.profile}/status/${data.id}`,
        status: 'posted',
      },
    ];
  }

  async comment(
    id: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails<{
      active_thread_finisher: boolean;
      thread_finisher: string;
      made_with_ai?: boolean;
      paid_partnership?: boolean;
    }>[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [accessTokenSplit, accessSecretSplit] = accessToken.split(':');
    const client = await this.getClient(accessToken);
    const [commentPost] = postDetails;

    // upload media for the comment
    const uploadAll = await this.uploadMedia(client, [commentPost]);

    const media_ids = (uploadAll[commentPost.id] || []).filter((f) => f);

    const replyToId = lastCommentId || postId;

    const tweetUrl = 'https://api.x.com/2/tweets';
    const tweetBody = {
      text: this.stripLinks()
        ? removeLinks(commentPost.message)
        : commentPost.message,
      ...(media_ids.length ? { media: { media_ids } } : {}),
      reply: { in_reply_to_tweet_id: replyToId },
      made_with_ai: !!commentPost?.settings?.made_with_ai,
      paid_partnership: !!commentPost?.settings?.paid_partnership,
    };

    const tweetResponse = await this.fetch(tweetUrl, {
      method: 'POST',
      headers: {
        Authorization: this.signOAuth1(
          'POST',
          tweetUrl,
          accessTokenSplit,
          accessSecretSplit
        ),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(tweetBody),
    });
    const { data } = (await tweetResponse.json()) as {
      data: { id: string };
    };

    return [
      {
        postId: data.id,
        id: commentPost.id,
        releaseURL: `https://twitter.com/${integration.profile}/status/${data.id}`,
        status: 'posted',
      },
    ];
  }

  private loadAllTweets = async (
    client: TwitterApi,
    id: string,
    until: string,
    since: string,
    token = '',
    page = 0,
    before = 0
  ): Promise<TweetV2[]> => {
    const tweets = await client.v2.userTimeline(id, {
      'tweet.fields': ['public_metrics'],
      'user.fields': [],
      'poll.fields': [],
      'place.fields': [],
      'media.fields': [],
      exclude: ['replies', 'retweets'],
      start_time: since,
      end_time: until,
      max_results: 100,
      ...(token ? { pagination_token: token } : {}),
    });

    const list = tweets.data.data || [];
    const loaded = before + list.length;

    // A page can hold fewer than 100 posts while more follow (replies and
    // reposts are filtered out of it), so page on while there is a
    // next_token. X keeps the latest 3,200 posts of a timeline; the page
    // count only guards against a token that never runs out.
    return [
      ...list,
      ...(tweets.meta?.next_token && loaded < 3200 && page + 1 < 100
        ? await this.loadAllTweets(
            client,
            id,
            until,
            since,
            tweets.meta.next_token,
            page + 1,
            loaded
          )
        : []),
    ];
  };

  async analytics(
    id: string,
    accessToken: string,
    date: number
  ): Promise<AnalyticsData[]> {
    if (process.env.DISABLE_X_ANALYTICS) {
      return [];
    }

    const until = dayjs().endOf('day');
    const since = dayjs().subtract(date > 100 ? 100 : date, 'day');

    const [accessTokenSplit, accessSecretSplit] = accessToken.split(':');
    const client = new TwitterApi({
      appKey: process.env.X_API_KEY!,
      appSecret: process.env.X_API_SECRET!,
      accessToken: accessTokenSplit,
      accessSecret: accessSecretSplit,
    });

    try {
      const tweets = uniqBy(
        await this.loadAllTweets(
          client,
          id,
          until.format('YYYY-MM-DDTHH:mm:ssZ'),
          since.format('YYYY-MM-DDTHH:mm:ssZ')
        ),
        (p) => p.id
      );

      if (tweets.length === 0) {
        return [];
      }

      // The timeline already carries each post's counts. The lookup by ids
      // it replaces took 100 ids at most (more posts left the channel with no
      // numbers) and was a second paid read.
      const metrics = tweets.reduce(
        (all, current) => {
          const counts = current.public_metrics;
          all.impression_count =
            (all.impression_count || 0) + +(counts?.impression_count || 0);
          all.bookmark_count =
            (all.bookmark_count || 0) + +(counts?.bookmark_count || 0);
          all.like_count = (all.like_count || 0) + +(counts?.like_count || 0);
          all.quote_count =
            (all.quote_count || 0) + +(counts?.quote_count || 0);
          all.reply_count =
            (all.reply_count || 0) + +(counts?.reply_count || 0);
          all.retweet_count =
            (all.retweet_count || 0) + +(counts?.retweet_count || 0);

          return all;
        },
        {
          impression_count: 0,
          bookmark_count: 0,
          like_count: 0,
          quote_count: 0,
          reply_count: 0,
          retweet_count: 0,
        }
      );

      return Object.entries(metrics).map(([key, value]) => ({
        label: key.replace('_count', '').replace('_', ' ').toUpperCase(),
        // The `since` datapoint is a synthetic 0, not a real prior-period
        // measurement, so a computed change would be a meaningless +100%.
        // Report no trend until X exposes a real time series.
        percentageChange: 0,
        data: [
          {
            total: String(0),
            date: since.format('YYYY-MM-DD'),
          },
          {
            total: String(value),
            date: until.format('YYYY-MM-DD'),
          },
        ],
      }));
    } catch (err) {
      this._logger.warn(`Error fetching X analytics: ${(err as Error)?.message ?? err}`);
    }
    return [];
  }

  async postAnalytics(
    integrationId: string,
    accessToken: string,
    postId: string,
    date: number
  ): Promise<AnalyticsData[]> {
    if (process.env.DISABLE_X_ANALYTICS) {
      return [];
    }

    const today = dayjs().format('YYYY-MM-DD');

    const [accessTokenSplit, accessSecretSplit] = accessToken.split(':');
    const client = new TwitterApi({
      appKey: process.env.X_API_KEY!,
      appSecret: process.env.X_API_SECRET!,
      accessToken: accessTokenSplit,
      accessSecret: accessSecretSplit,
    });

    try {
      // Fetch the specific tweet with public metrics
      const tweet = await client.v2.singleTweet(postId, {
        'tweet.fields': ['public_metrics', 'created_at'],
      });

      if (!tweet?.data?.public_metrics) {
        return [];
      }

      const metrics = tweet.data.public_metrics;

      const result: AnalyticsData[] = [];

      if (metrics.impression_count !== undefined) {
        result.push({
          label: 'Impressions',
          percentageChange: 0,
          data: [{ total: String(metrics.impression_count), date: today }],
        });
      }

      if (metrics.like_count !== undefined) {
        result.push({
          label: 'Likes',
          percentageChange: 0,
          data: [{ total: String(metrics.like_count), date: today }],
        });
      }

      if (metrics.retweet_count !== undefined) {
        result.push({
          label: 'Retweets',
          percentageChange: 0,
          data: [{ total: String(metrics.retweet_count), date: today }],
        });
      }

      if (metrics.reply_count !== undefined) {
        result.push({
          label: 'Replies',
          percentageChange: 0,
          data: [{ total: String(metrics.reply_count), date: today }],
        });
      }

      if (metrics.quote_count !== undefined) {
        result.push({
          label: 'Quotes',
          percentageChange: 0,
          data: [{ total: String(metrics.quote_count), date: today }],
        });
      }

      if (metrics.bookmark_count !== undefined) {
        result.push({
          label: 'Bookmarks',
          percentageChange: 0,
          data: [{ total: String(metrics.bookmark_count), date: today }],
        });
      }

      return result;
    } catch (err) {
      this._logger.warn(`Error fetching X post analytics: ${(err as Error)?.message ?? err}`);
    }

    return [];
  }

  override async mention(token: string, d: { query: string }) {
    const [accessTokenSplit, accessSecretSplit] = token.split(':');
    const client = new TwitterApi({
      appKey: process.env.X_API_KEY!,
      appSecret: process.env.X_API_SECRET!,
      accessToken: accessTokenSplit,
      accessSecret: accessSecretSplit,
    });

    try {
      const data = await client.v2.userByUsername(d.query, {
        'user.fields': ['username', 'name', 'profile_image_url'],
      });

      if (!data?.data?.username) {
        return [];
      }

      return [
        {
          id: data.data.username,
          image: data.data.profile_image_url,
          label: data.data.name,
        },
      ];
    } catch (err) {
      this._logger.warn(`Error looking up X mention: ${(err as Error)?.message ?? err}`);
    }
    return [];
  }

  mentionFormat(idOrHandle: string, name: string) {
    return `@${idOrHandle}`;
  }
}
