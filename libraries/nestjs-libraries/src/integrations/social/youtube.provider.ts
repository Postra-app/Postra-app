import { HttpException } from '@nestjs/common';
import { fetchMediaStream } from '@gitroom/nestjs-libraries/media/fetch.media.buffer';
import {
  AnalyticsData,
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { Auth, Common, google, youtube_v3 } from 'googleapis';
import axios from 'axios';
import { YoutubeSettingsDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/youtube.settings.dto';
import {
  BadBody,
  PlatformBusy,
  RefreshToken,
  SocialAbstract,
  ValidityMedia,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import * as process from 'node:process';
import { weightedAverage } from '@gitroom/nestjs-libraries/integrations/social/analytics.utils';
import dayjs from 'dayjs';
import Schema$Video = youtube_v3.Schema$Video;
import { Rules } from '@gitroom/nestjs-libraries/chat/rules.description.decorator';

// First comment (commentThreads.insert) needs youtube.force-ssl, a sensitive
// scope Google verifies per app. The sign-in asks for it only where comments
// are offered (youtubeCommentsOffered).
export const YOUTUBE_COMMENT_SCOPE =
  'https://www.googleapis.com/auth/youtube.force-ssl';
export const YOUTUBE_COMMENT_MAX_LENGTH = 10000;

// Who is offered first comment on YouTube: everyone when
// YOUTUBE_COMMENTS_FOR says so (set where the Google project is verified for
// the scope), otherwise a Postra administrator and the
// organisations that preview new platforms (PREVIEW_ORGANIZATIONS; the same
// list as isPreviewOrganization, read here to keep the provider free of the
// integration manager).
export const youtubeCommentsOffered = (
  isSuperAdmin: boolean,
  orgId?: string
) =>
  process.env.YOUTUBE_COMMENTS_FOR === 'everyone' ||
  isSuperAdmin ||
  (!!orgId &&
    (process.env.PREVIEW_ORGANIZATIONS || '')
      .split(',')
      .map((id) => id.trim())
      .includes(orgId));

const clientAndYoutube = () => {
  const client = new google.auth.OAuth2({
    clientId: process.env.YOUTUBE_CLIENT_ID,
    clientSecret: process.env.YOUTUBE_CLIENT_SECRET,
    redirectUri: `${process.env.FRONTEND_URL}/integrations/social/youtube`,
  });

  const youtube = (newClient: Auth.OAuth2Client) =>
    google.youtube({
      version: 'v3',
      auth: newClient,
    });

  const youtubeAnalytics = (newClient: Auth.OAuth2Client) =>
    google.youtubeAnalytics({
      version: 'v2',
      auth: newClient,
    });

  const oauth2 = (newClient: Auth.OAuth2Client) =>
    google.oauth2({
      version: 'v2',
      auth: newClient,
    });

  return { client, youtube, oauth2, youtubeAnalytics };
};

@Rules('YouTube must have on video attachment, it cannot be empty')
export class YoutubeProvider extends SocialAbstract implements SocialProvider {
  override maxConcurrentJob = 200; // YouTube has strict upload quotas
  identifier = 'youtube';
  refreshBeforePublish = true;
  name = 'YouTube';
  isBetweenSteps = true;
  dto = YoutubeSettingsDto;
  // Sensitive scopes only: upload uses youtube.upload, reads use
  // youtube.readonly / yt-analytics.readonly. youtube.force-ssl (first
  // comment) is sensitive too, so Google verifies it without a CASA
  // assessment; it is optional and asked for only where comments are offered.
  scopes = [
    'https://www.googleapis.com/auth/userinfo.profile',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/youtube.upload',
    'https://www.googleapis.com/auth/yt-analytics.readonly',
  ];

  commentScope = YOUTUBE_COMMENT_SCOPE;
  optionalScopes = [YOUTUBE_COMMENT_SCOPE];
  editor = 'normal' as const;
  maxLength() {
    return 5000;
  }
  commentMaxLength() {
    return YOUTUBE_COMMENT_MAX_LENGTH;
  }

  commentWithoutText() {
    return 'A YouTube comment needs text.';
  }

  override async checkValidity(
    items: Array<ValidityMedia[]>
  ): Promise<string | true> {
    const [firstItems] = items ?? [];
    if (items?.[0]?.length !== 1) {
      return 'You need one media';
    }
    if ((firstItems?.[0]?.path?.indexOf?.('mp4') ?? -1) === -1) {
      return 'Item must be a video';
    }
    return true;
  }

  override handleErrors(body: string):
    | {
        type: 'refresh-token' | 'bad-body';
        value: string;
      }
    | undefined {
    if (body.includes('invalidTags')) {
      return {
        type: 'bad-body',
        value: 'The maximum allowed is 500 characters in total.',
      };
    }

    if (body.includes('invalidTitle')) {
      return {
        type: 'bad-body',
        value:
          'We have uploaded your video but we could not set the title. Title is too long.',
      };
    }

    if (body.includes('invalidDescription')) {
      return {
        type: 'bad-body',
        value:
          'Your video description is invalid, it may contain disallowed characters such as < or >.',
      };
    }

    if (body.includes('invalidCategoryId')) {
      return {
        type: 'bad-body',
        value: 'The selected video category is invalid.',
      };
    }

    if (body.includes('invalidPublishAt')) {
      return {
        type: 'bad-body',
        value: 'The scheduled publishing time is invalid.',
      };
    }

    if (body.includes('invalidRecordingDetails')) {
      return {
        type: 'bad-body',
        value: 'The recording details for the video are invalid.',
      };
    }

    if (body.includes('invalidVideoGameRating')) {
      return {
        type: 'bad-body',
        value: 'The video game rating is invalid.',
      };
    }

    if (body.includes('invalidFilename')) {
      return {
        type: 'bad-body',
        value: 'The video file name is invalid.',
      };
    }

    if (body.includes('defaultLanguageNotSet')) {
      return {
        type: 'bad-body',
        value:
          'We could not set the localized video details because no default language is set.',
      };
    }

    if (body.includes('invalidVideoMetadata')) {
      return {
        type: 'bad-body',
        value:
          'Some of the video details are invalid, please review the title, description and tags.',
      };
    }

    if (body.includes('mediaBodyRequired')) {
      return {
        type: 'bad-body',
        value:
          'The video file is missing or could not be read, please re-upload the video.',
      };
    }

    if (body.includes('imageFormatUnsupported')) {
      return {
        type: 'bad-body',
        value:
          'We have uploaded your video but the thumbnail format is not supported, please use JPEG or PNG.',
      };
    }

    if (body.includes('imageTooTall')) {
      return {
        type: 'bad-body',
        value:
          'We have uploaded your video but the thumbnail image is too tall.',
      };
    }

    if (body.includes('imageTooWide')) {
      return {
        type: 'bad-body',
        value:
          'We have uploaded your video but the thumbnail image is too wide.',
      };
    }

    // Google reports the project's exhausted daily upload quota with the same
    // reason (rateLimitExceeded) as a short throttle; the detail names it.
    // It is Postra's Google project, so it hits every user at once.
    if (body.includes('defaultVideoInsertPerDayPerProject')) {
      return {
        type: 'bad-body',
        value:
          "YouTube's daily upload quota is used up for today. Please reschedule this post for tomorrow.",
      };
    }

    if (body.includes('rateLimitExceeded')) {
      return {
        type: 'bad-body',
        value:
          'You are sending requests too quickly, please wait a little while and try again.',
      };
    }

    if (body.includes('failedPrecondition')) {
      return {
        type: 'bad-body',
        value:
          'We have uploaded your video but we could not set the thumbnail. Thumbnail size is too large.',
      };
    }

    if (body.includes('uploadLimitExceeded')) {
      return {
        type: 'bad-body',
        value:
          'You have reached your daily upload limit, please try again tomorrow.',
      };
    }

    if (body.includes('youtubeSignupRequired')) {
      return {
        type: 'bad-body',
        value:
          'You have to link your youtube account to your google account first.',
      };
    }

    if (body.includes('youtube.thumbnail')) {
      return {
        type: 'bad-body',
        value:
          'Your account is not verified, we have uploaded your video but we could not set the thumbnail. Please verify your account and try again.',
      };
    }

    // An HTTP 401: "Unauthorized" came from the serialised statusText, which
    // gaxios 7+ no longer includes; the status itself is still serialised.
    if (body.includes('Unauthorized') || body.includes('"status":401')) {
      return {
        type: 'refresh-token',
        value:
          'Token expired or invalid, please reconnect your YouTube account.',
      };
    }

    if (body.includes('UNAUTHENTICATED') || body.includes('invalid_grant')) {
      return {
        type: 'refresh-token',
        value: 'Please re-authenticate your YouTube account',
      };
    }

    return undefined;
  }

  // Google refuses a refresh with invalid_rapt when a Workspace admin's
  // session policy demands a fresh sign-in; reconnecting alone keeps failing
  // (upstream 49aa92ac).
  refreshErrorMessage(err: any): string | undefined {
    const data = err?.response?.data || {};
    const text = `${data.error_subtype || ''} ${data.error_description || ''} ${
      err?.message || ''
    }`;
    if (text.includes('invalid_rapt')) {
      return `because your organisation's Google Workspace session policy cancelled its access. Ask your Google Workspace admin to mark Postra as a trusted app and turn on "Exempt trusted apps" (https://support.google.com/a/answer/9368756), then reconnect the channel`;
    }
    return undefined;
  }

  async refreshToken(refresh_token: string): Promise<AuthTokenDetails> {
    const { client, oauth2 } = clientAndYoutube();
    client.setCredentials({ refresh_token });
    const { credentials } = await client.refreshAccessToken();
    const user = oauth2(client);
    const expiryDate = new Date(credentials.expiry_date!);
    const unixTimestamp =
      Math.floor(expiryDate.getTime() / 1000) -
      Math.floor(new Date().getTime() / 1000);

    const { data } = await user.userinfo.get();

    return {
      accessToken: credentials.access_token!,
      expiresIn: unixTimestamp!,
      refreshToken: credentials.refresh_token ?? refresh_token,
      id: data.id!,
      name: data.name!,
      picture: data?.picture || '',
      username: '',
    };
  }

  async generateAuthUrl(
    _clientInformation?: unknown,
    options?: { comments?: boolean }
  ) {
    const state = makeSecureId(7);
    const { client } = clientAndYoutube();
    return {
      url: client.generateAuthUrl({
        access_type: 'offline',
        // select_account: without it Google may take the only account signed in
        // in this browser, which is often not the one that owns the YouTube channel.
        prompt: 'select_account consent',
        state,
        redirect_uri: `${process.env.FRONTEND_URL}/integrations/social/youtube`,
        scope: [
          ...this.scopes,
          ...(options?.comments ? [YOUTUBE_COMMENT_SCOPE] : []),
        ],
      }),
      codeVerifier: makeSecureId(11),
      state,
    };
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }) {
    const { client, oauth2 } = clientAndYoutube();
    const { tokens } = await client.getToken(params.code);
    client.setCredentials(tokens);
    const { scopes } = await client.getTokenInfo(tokens.access_token!);
    this.checkScopes(this.scopes, scopes);

    const user = oauth2(client);
    const { data } = await user.userinfo.get();

    const expiryDate = new Date(tokens.expiry_date!);
    const unixTimestamp =
      Math.floor(expiryDate.getTime() / 1000) -
      Math.floor(new Date().getTime() / 1000);

    return {
      accessToken: tokens.access_token!,
      expiresIn: unixTimestamp,
      refreshToken: tokens.refresh_token!,
      id: data.id!,
      name: data.name!,
      picture: data?.picture || '',
      username: '',
      // Whether first comment works on this channel (comment.capability.ts).
      grantedScopes: scopes,
    };
  }

  async comment(
    _id: string,
    postId: string,
    _lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails[]
  ): Promise<PostResponse[]> {
    const [commentPost] = postDetails;
    const text = String(commentPost?.message || '').trim();
    if (!text) {
      throw new BadBody('youtube-comment', 'empty comment', Buffer.from(''), this.commentWithoutText());
    }
    if (text.length > YOUTUBE_COMMENT_MAX_LENGTH) {
      throw new BadBody(
        'youtube-comment',
        'comment too long',
        Buffer.from(''),
        `A YouTube comment can have up to ${YOUTUBE_COMMENT_MAX_LENGTH} characters.`
      );
    }

    const { client, youtube } = clientAndYoutube();
    client.setCredentials({ access_token: accessToken });
    let threadId: string;
    try {
      const { data } = await youtube(client).commentThreads.insert({
        part: ['snippet'],
        requestBody: {
          snippet: {
            videoId: postId,
            topLevelComment: { snippet: { textOriginal: text } },
          },
        },
      });
      threadId = data.id!;
    } catch (err) {
      const busy = this.whenBusy(err);
      if (busy instanceof PlatformBusy) {
        throw busy;
      }
      throw new BadBody(
        'youtube-comment',
        (err as Error)?.message || 'comment refused',
        Buffer.from(''),
        `YouTube did not accept the comment: ${(err as Error)?.message || 'no reason given'}`
      );
    }

    return [
      {
        id: commentPost.id,
        postId: threadId,
        releaseURL: `https://www.youtube.com/watch?v=${postId}&lc=${threadId}`,
        status: 'success',
      },
    ];
  }

  async pages(accessToken: string) {
    const { client, youtube } = clientAndYoutube();
    client.setCredentials({ access_token: accessToken });
    const youtubeClient = youtube(client);

    // Google's error goes to the caller: an empty list means "no channel on
    // this account", which is what the customer is then told.
    try {
      // Get all channels the user has access to
      const response = await youtubeClient.channels.list({
        part: ['snippet', 'contentDetails', 'statistics'],
        mine: true,
      });

      const channels = response.data.items || [];

      return channels.map((channel) => ({
        id: channel.id!,
        name: channel.snippet?.title || 'Unnamed Channel',
        picture: {
          data: {
            url: channel.snippet?.thumbnails?.default?.url || '',
          },
        },
        username: channel.snippet?.customUrl || '',
        subscriberCount: channel.statistics?.subscriberCount || '0',
      }));
    } catch (error) {
      // Google answers "youtubeSignupRequired" for a Google account that has
      // no YouTube channel (upstream fb70122ac): that is the empty list, so
      // the customer is told there is no channel on this account instead of
      // a general failure.
      if (
        `${(error as Error)?.message} ${JSON.stringify(
          (error as any)?.response?.data ?? (error as any)?.errors ?? {}
        )}`.includes('youtubeSignupRequired')
      ) {
        return [];
      }
      console.error('Failed to fetch YouTube channels:', (error as Error)?.message);
      throw error;
    }
  }

  async fetchPageInformation(accessToken: string, data: { id: string }) {
    const { client, youtube } = clientAndYoutube();
    client.setCredentials({ access_token: accessToken });
    const youtubeClient = youtube(client);

    try {
      // Only the token's own channels: `id: [data.id]` returned any public
      // channel, so a client could name channel C while the token belongs to
      // D, and videos.insert (which takes no channel id) uploaded to D under
      // C's name.
      const response = await youtubeClient.channels.list({
        part: ['snippet', 'contentDetails', 'statistics'],
        mine: true,
      });

      const channel = response.data.items?.find(
        (item) => item.id === String(data?.id)
      );

      // The id comes from the client: a channel the token does not own is
      // the caller's mistake (404), not a server error.
      if (!channel) {
        throw new HttpException('Channel not found', 404);
      }

      return {
        id: channel.id!,
        name: channel.snippet?.title || 'Unnamed Channel',
        access_token: accessToken,
        picture: channel.snippet?.thumbnails?.default?.url || '',
        username: channel.snippet?.customUrl || '',
      };
    } catch (error) {
      console.error('Failed to fetch YouTube channel information:', error);
      throw error;
    }
  }

  async reConnect(
    id: string,
    requiredId: string,
    accessToken: string
  ): Promise<Omit<AuthTokenDetails, 'refreshToken' | 'expiresIn'>> {
    // Not through pages(): it swallows Google's error, so a revoked scope or
    // a Workspace block read as a missing channel (upstream #1884).
    const { client, youtube } = clientAndYoutube();
    client.setCredentials({ access_token: accessToken });
    const { data } = await youtube(client).channels.list({
      part: ['id'],
      mine: true,
    });

    if (!(data.items || []).some((p) => p.id === requiredId)) {
      throw new Error('Channel not found');
    }

    const information = await this.fetchPageInformation(accessToken, {
      id: requiredId,
    });

    return {
      id: information.id,
      name: information.name,
      accessToken: information.access_token,
      picture: information.picture,
      username: information.username,
    };
  }

  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails[]
  ): Promise<PostResponse[]> {
    const [firstPost, ...comments] = postDetails;

    const { client, youtube } = clientAndYoutube();
    client.setCredentials({ access_token: accessToken });
    const youtubeClient = youtube(client);

    const { settings }: { settings: YoutubeSettingsDto } = firstPost;

    // The media path comes from the client, so the download goes through the
    // SSRF guard (upstream 6c4a8ca4). A hung CDN download used to stall the
    // publish into the activity timeout, and the retry re-uploaded the video
    // (H1) — hence the 60 s limit on the response headers.
    const videoStream = await fetchMediaStream(firstPost?.media?.[0]?.path);

    // googleapis' own response type (gaxios is not our dependency, and a
    // deep import picked whichever copy pnpm hoisted).
    const all: Common.GaxiosResponseWithHTTP2<Schema$Video> = await this.runInConcurrent(
      async () =>
        youtubeClient.videos.insert({
          part: ['id', 'snippet', 'status'],
          notifySubscribers: true,
          requestBody: {
            snippet: {
              title: settings.title,
              description: firstPost?.message,
              ...(settings?.tags?.length
                ? { tags: settings.tags.map((p) => p.label) }
                : {}),
            },
            status: {
              privacyStatus: settings.type,
              selfDeclaredMadeForKids:
                settings.selfDeclaredMadeForKids === 'yes',
              ...(settings.made_with_ai === true
                ? { containsSyntheticMedia: true }
                : {}),
            },
          },
          media: {
            body: videoStream,
          },
        }),
      true
    );

    return [
      {
        id: firstPost.id,
        releaseURL: `https://www.youtube.com/watch?v=${all?.data?.id}`,
        postId: all?.data?.id!,
        status: 'success',
      },
    ];
  }

  async analytics(
    id: string,
    accessToken: string,
    date: number
  ): Promise<AnalyticsData[]> {
    // Always surface the same six panels. With no rows yet (brand-new channel /
    // YouTube's 24-48h analytics processing delay) they render as zeros — like
    // the other networks — instead of the misleading "needs to be refreshed"
    // empty-state. `data` is always an array so the frontend's .reduce can't
    // throw on an undefined value.
    const panels: {
      label: string;
      key: string;
      average?: boolean;
      unit?: 'percent' | 'seconds';
    }[] = [
      { label: 'Estimated Minutes Watched', key: 'estimatedMinutesWatched' },
      // Seconds, not a percentage: the card read "95.00%" for 95 seconds.
      {
        label: 'Average View Duration',
        key: 'averageViewDuration',
        average: true,
        unit: 'seconds',
      },
      {
        label: 'Average View Percentage',
        key: 'averageViewPercentage',
        average: true,
        unit: 'percent',
      },
      { label: 'Subscribers Gained', key: 'subscribersGained' },
      { label: 'Subscribers Lost', key: 'subscribersLost' },
      { label: 'Likes', key: 'likes' },
    ];
    const build = (rows: any[]): AnalyticsData[] =>
      panels.map(({ label, key, average, unit }) => ({
        label,
        percentageChange: 0,
        // An average over the period is the days weighted by their views:
        // a day with one view counted as much as a day with a thousand.
        ...(average
          ? {
              average: true,
              unit,
              summary: weightedAverage(
                rows.map((p: any) => ({ rate: p[key], weight: p.views })),
              ),
            }
          : {}),
        data: rows.map((p: any) => ({ total: p[key], date: p.day })),
      }));

    try {
      const endDate = dayjs().format('YYYY-MM-DD');
      const startDate = dayjs().subtract(date, 'day').format('YYYY-MM-DD');

      const { client, youtubeAnalytics } = clientAndYoutube();
      client.setCredentials({ access_token: accessToken });

      const youtubeClient = youtubeAnalytics(client);
      const { data } = await youtubeClient.reports.query({
        ids: 'channel==MINE',
        startDate,
        endDate,
        metrics:
          'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,likes,subscribersLost',
        dimensions: 'day',
        sort: 'day',
      });

      const columns = data?.columnHeaders?.map((p) => p.name) ?? [];
      const rows =
        data?.rows?.map((p) =>
          columns.reduce((acc, curr, index) => {
            acc[curr!] = p[index];
            return acc;
          }, {} as any)
        ) ?? [];

      if (!rows.length) {
        console.error(
          '[analytics:youtube] no rows for',
          id,
          '- new channel / YouTube has a 24-48h analytics processing delay; showing zeros.'
        );
      }
      return build(rows);
    } catch (err: any) {
      console.error(
        '[analytics:youtube] reports.query failed for',
        id,
        '-',
        err?.cause?.errors?.[0]?.message || err?.message || err
      );
      // Show the panels with no data instead of blanking the whole tab.
      return build([]);
    }
  }

  async postAnalytics(
    integrationId: string,
    accessToken: string,
    postId: string,
    date: number
  ): Promise<AnalyticsData[]> {
    const today = dayjs().format('YYYY-MM-DD');

    try {
      const { client, youtube } = clientAndYoutube();
      client.setCredentials({ access_token: accessToken });
      const youtubeClient = youtube(client);

      // Fetch video statistics
      const response = await youtubeClient.videos.list({
        part: ['statistics', 'snippet'],
        id: [postId],
      });

      const video = response.data.items?.[0];

      if (!video || !video.statistics) {
        return [];
      }

      const stats = video.statistics;
      const result: AnalyticsData[] = [];

      if (stats.viewCount !== undefined) {
        result.push({
          label: 'Views',
          percentageChange: 0,
          data: [{ total: String(stats.viewCount), date: today }],
        });
      }

      if (stats.likeCount !== undefined) {
        result.push({
          label: 'Likes',
          percentageChange: 0,
          data: [{ total: String(stats.likeCount), date: today }],
        });
      }

      if (stats.commentCount !== undefined) {
        result.push({
          label: 'Comments',
          percentageChange: 0,
          data: [{ total: String(stats.commentCount), date: today }],
        });
      }

      if (stats.favoriteCount !== undefined) {
        result.push({
          label: 'Favorites',
          percentageChange: 0,
          data: [{ total: String(stats.favoriteCount), date: today }],
        });
      }

      return result;
    } catch (err: any) {
      // An expired or revoked token answered as "no statistics" for good;
      // checkPostAnalytics refreshes the token and retries once (upstream
      // 96b78476).
      if (err?.response?.status === 401) {
        throw new RefreshToken(
          this.identifier,
          JSON.stringify(err.response.data || {}),
          '{}'
        );
      }
      console.error(
        'Error fetching YouTube post analytics:',
        err?.message || err
      );
      return [];
    }
  }
}
