import type {
  PostImageFormat,
  PostImageLimit,
} from '@gitroom/nestjs-libraries/upload/postable.image';
import { Integration } from '@prisma/client';

export interface ClientInformation {
  client_id: string;
  client_secret: string;
  instanceUrl: string;
}
export interface IAuthenticator {
  authenticate(
    params: {
      code: string;
      codeVerifier: string;
      refresh?: string;
      // The organisation connecting, for proofs bound to it (Telegram).
      organizationId?: string;
    },
    clientInformation?: ClientInformation
  ): Promise<AuthTokenDetails | string>;
  refreshToken(refreshToken: string): Promise<AuthTokenDetails>;
  // Connect with a user token the platform's own mobile SDK handed to the
  // app (it switches to the platform's installed app, which is already signed
  // in), instead of an OAuth code. The provider must prove the token was
  // issued for our app before it uses it.
  authenticateSdkToken?(token: string): Promise<AuthTokenDetails>;
  reConnect?(
    id: string,
    requiredId: string,
    accessToken: string
  ): Promise<Omit<AuthTokenDetails, 'refreshToken' | 'expiresIn'>>;
  generateAuthUrl(
    clientInformation?: ClientInformation,
    // comments: ask for the provider's optional first-comment scope too
    // (YouTube, while Google has not verified it for everyone).
    options?: { comments?: boolean }
  ): Promise<GenerateAuthUrlResponse>;
  analytics?(
    id: string,
    accessToken: string,
    date: number
  ): Promise<AnalyticsData[]>;
  postAnalytics?(
    integrationId: string,
    accessToken: string,
    postId: string,
    fromDate: number,
    // The post's link, for platforms whose post id alone is not enough to
    // find it (Discord: the channel).
    releaseURL?: string
  ): Promise<AnalyticsData[]>;
  // The final post id and link to store when the saved releaseId is still a
  // temporary one (TikTok publish ids); undefined when there is nothing to
  // resolve (yet).
  // Why a token refresh failed, in words for the customer's notice
  // ("Could not refresh your <provider> channel <this>"); undefined = generic.
  refreshErrorMessage?(err: any): string | undefined;
  resolveReleaseId?(
    accessToken: string,
    releaseId: string,
    integration: Integration
  ): Promise<{ postId: string; releaseURL: string } | undefined>;
  changeNickname?(
    id: string,
    accessToken: string,
    name: string
  ): Promise<{ name: string }>;
  changeProfilePicture?(
    id: string,
    accessToken: string,
    url: string
  ): Promise<{ url: string }>;
  missing?(
    id: string,
    accessToken: string
  ): Promise<{ id: string; url: string }[]>;
}

export interface AnalyticsData {
  label: string;
  data: Array<{ total: string; date: string }>;
  percentageChange: number;
  // A rate or an average: the card shows the mean of the days (or `summary`)
  // and the trend in percentage points, not a sum.
  average?: boolean;
  // The value for the whole period when it is not the sum (or the mean) of
  // the days: a click rate is clicks / impressions over the period.
  summary?: number;
  // How the card shows the value; a count when absent.
  unit?: 'percent' | 'seconds';
}


export type GenerateAuthUrlResponse = {
  url: string;
  codeVerifier: string;
  state: string;
};

export type AuthTokenDetails = {
  id: string;
  name: string;
  error?: string;
  accessToken: string; // The obtained access token
  refreshToken?: string; // The refresh token, if applicable
  expiresIn?: number; // The duration in seconds for which the access token is valid
  picture?: string;
  username: string;
  // What the platform actually granted this token, when the provider can tell.
  // Persisted on the integration so features gated on an optional scope know
  // whether this particular channel can use them.
  grantedScopes?: string[];
  additionalSettings?: {
    title: string;
    description: string;
    type: 'checkbox' | 'text' | 'textarea';
    value: any;
    regex?: string;
  }[];
};

export interface ISocialMediaIntegration {
  post(
    id: string,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]>; // Schedules a new post

  comment?(
    id: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]>; // Schedules a new post

  // For a provider whose comments use an access of their own, kept in
  // customInstanceDetails (TikTok): called before comment() with the stored
  // value, answers the renewed value to store, or nothing when it is still
  // good.
  refreshCommentAccess?(integration: Integration): Promise<string | undefined>;
}

export type PostResponse = {
  id: string; // The db internal id of the post
  postId: string; // The ID of the scheduled post returned by the platform
  releaseURL: string; // The URL of the post on the platform
  status: string; // Status of the operation or initial post status
  // A comment that found the post's public id while the post still has a
  // temporary one (TikTok, published during its review): the post's own id
  // and link to store.
  parentRelease?: { postId: string; releaseURL: string };
  // The account's name on the platform today, where publishing learns it. The
  // name saved when the channel was connected goes out of date when the
  // account is renamed, and the post preview shows it to anyone with the link.
  username?: string;
};

export type PostDetails<T = any> = {
  id: string;
  message: string;
  settings: T;
  media?: MediaContent[];
  poll?: PollDetails;
};

export type PollDetails = {
  options: string[]; // Array of poll options
  duration: number; // Duration in hours for which the poll will be active
};

export type MediaContent = {
  type: 'image' | 'video'; // Type of the media content
  path: string;
  alt?: string;
  thumbnail?: string;
  thumbnailTimestamp?: number;
  // Came from an image or video model. A record for the library only: the AI
  // label on a post is the author's choice, never set from this.
  aiGenerated?: boolean;
};

export type FetchPageInformationResult = {
  id: string;
  name: string;
  access_token: string;
  picture: string;
  username: string;
};

export interface SocialProvider
  extends IAuthenticator,
    ISocialMediaIntegration {
  identifier: string;
  refreshWait?: boolean;
  // The image formats the platform takes. A post's image in any other format
  // is converted when it publishes (toAcceptedImage); without this list every
  // image goes out as it was uploaded.
  acceptedImages?: PostImageFormat[];
  // The largest image the platform takes. A larger one is made smaller when
  // the post publishes; the file in the library stays as it was uploaded.
  maxImageSize?: PostImageLimit;
  stripLinks?: () => boolean;
  refreshCron?: boolean;
  // The token cannot be refreshed and does not expire on its stored
  // expiration date (Facebook and Instagram page tokens), so it is never
  // refreshed before a call; only a token the platform rejects is.
  noRefreshBeforeCall?: boolean;
  // The access token lives a day or less, nothing refreshes it on a schedule
  // (no refreshCron) and publishing calls the platform with it. When its
  // stored expiry has passed, it is refreshed before the post goes out
  // instead of after the platform refuses it. Not for a provider
  // that publishes with another token (Discord posts with the bot's).
  refreshBeforePublish?: boolean;
  // Posts go to a page or location the customer picks after the login
  // step; until then the channel holds the account id and cannot publish.
  pageRequiredToPost?: boolean;
  // Seconds page analytics and post statistics are kept, for a platform
  // with daily API limits shared by every customer (LinkedIn Pages).
  // Unset: page analytics an hour,
  // post statistics loaded live.
  analyticsCacheSeconds?: number;
  dto?: any;
  maxLength: (additionalSettings?: any) => number;
  // A comment's limit when it is smaller than the post's.
  commentMaxLength?: () => number;
  // Why a comment that has files and no text cannot go out here, or true when
  // it can. Unset: the platform takes a comment without text.
  commentWithoutText?: (media: { path: string }[]) => string | true;
  // Asks the platform whether this account takes Trial Reels.
  trialReelSupport?: (
    internalId: string,
    token: string,
    videoUrl: string
  ) => Promise<'yes' | 'no' | 'unknown'>;
  checkValidity(
    posts: Array<{ path: string; thumbnail?: string; alt?: string }[]>,
    settings: any,
    additionalSettings: any[]
  ): Promise<string | true>;
  isWeb3?: boolean;
  isChromeExtension?: boolean;
  extensionCookies?: { name: string; domain: string }[];
  editor: 'none' | 'normal' | 'markdown' | 'html';
  customFields?: () => Promise<
    {
      key: string;
      label: string;
      defaultValue?: string;
      validation: string;
      type: 'text' | 'password';
    }[]
  >;
  name: string;
  toolTip?: string;
  oneTimeToken?: boolean;
  isBetweenSteps: boolean;
  // several pages of one login can be picked at once, each saved as a channel
  multiAdd?: boolean;
  scopes: string[];
  // Scopes we ask the platform for but must NOT require to finish a connect.
  // Meta grants Standard-access scopes only to accounts holding a role in the
  // app, so requiring one rejects every external user (#188). Features that
  // need them check the token's granted scopes at runtime instead.
  optionalScopes?: string[];
  // The scope comment() needs. When set, first comment is offered only on
  // channels whose token was actually granted it.
  commentScope?: string;
  // Set when the provider implements comment() but no token can ever use it
  // (the platform retired the permission), so publish must not try at all.
  commentsDisabled?: boolean;
  externalUrl?: (
    url: string
  ) => Promise<{ client_id: string; client_secret: string }>;
  // A platform of many servers (Mastodon). `externalUrl` on the way in may name
  // one; without it, or for the server we have keys for, everything stays as on
  // any other platform. A reconnect goes to the server the channel is on.
  readonly defaultServer?: string;
  registerOnServer?: (typed: string) => Promise<ClientInformation | undefined>;
  serverOfAccount?: (accountId: string) => string | undefined;
  mention?: (
    token: string,
    data: { query: string },
    id: string,
    integration: Integration
  ) => Promise<
    | { id: string; label: string; image: string; doNotCache?: boolean }[]
    | { none: true }
  >;
  mentionFormat?(idOrHandle: string, name: string): string;
  // A Markdown platform that reads "__text__" as underline, not bold.
  markdownUnderline?: boolean;
  fetchPageInformation?(
    accessToken: string,
    data: any
  ): Promise<FetchPageInformationResult>;
  // Lightweight liveness check for a connected channel's token. Returns false
  // ONLY when the platform clearly reports the token as revoked/invalid;
  // transient errors must return true so a working channel is never flagged.
  checkToken?(token: string, internalId: string): Promise<boolean>;
}
