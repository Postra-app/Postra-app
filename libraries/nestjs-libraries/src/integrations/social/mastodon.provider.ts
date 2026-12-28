import {
  PostImageFormat,
  PostImageLimit,
} from '@gitroom/nestjs-libraries/upload/postable.image';
import {
  AnalyticsData,
  AuthTokenDetails,
  ClientInformation,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { fetchMediaBuffer } from '@gitroom/nestjs-libraries/media/fetch.media.buffer';
import {
  SocialAbstract,
  ValidityMedia,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { instanceFetch } from '@gitroom/nestjs-libraries/integrations/instance.fetch';
import {
  defaultMastodonUrl,
  isDefaultMastodon,
  mastodonServer,
  mastodonUrlOf,
} from '@gitroom/nestjs-libraries/integrations/social/mastodon.server';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import dayjs from 'dayjs';
import { Integration } from '@prisma/client';
import { number, string } from 'yup';
import {
  MASTODON_VISIBILITY,
  MastodonDto,
} from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/mastodon.dto';

export class MastodonProvider extends SocialAbstract implements SocialProvider {
  override maxConcurrentJob = 5; // Mastodon instances typically have generous limits
  identifier = 'mastodon';
  name = 'Mastodon';
  get defaultServer() {
    return new URL(defaultMastodonUrl()).host;
  }
  isBetweenSteps = false;
  scopes = ['write:statuses', 'profile', 'write:media'];
  editor = 'normal' as const;
  acceptedImages: PostImageFormat[] = ['jpeg', 'png', 'gif', 'webp'];
  // The defaults of a Mastodon server (GET /api/v2/instance,
  // media_attachments: image_matrix_limit and image_size_limit).
  maxImageSize: PostImageLimit = {
    pixels: 33_177_600,
    bytes: 16 * 1024 * 1024,
  };
  // Read by GET /integration-settings and the MCP integrationSchema; without
  // it both said Mastodon has no settings (visibility has).
  dto = MastodonDto;
  // A server the customer named is reached through the guarded fetch, which
  // checks the address of every connection. The Request makes the runtime write
  // the form out: the undici package does not recognise the runtime's FormData.
  protected override httpFetch = ((url: string, init?: RequestInit) => {
    const own = new URL(defaultMastodonUrl()).origin;
    const { origin, pathname, search } = new URL(url);
    return origin === own
      ? fetch(`${own}${pathname}${search}`, init)
      : instanceFetch(new Request(url, init));
  }) as typeof globalThis.fetch;

  // Mastodon had no media check, so a post the platform refuses
  // was scheduled without a word and failed at publish time.
  override async checkValidity(
    posts: Array<ValidityMedia[]>
  ): Promise<string | true> {
    const isVideoOrGif = (m: ValidityMedia) =>
      ['mp4', 'mov', 'gif'].some((ext) => hasExtension(m?.path, ext));
    for (const media of posts || []) {
      const items = media || [];
      if (items.length > 1 && items.some(isVideoOrGif)) {
        return 'Mastodon allows one video or GIF per post, without other media.';
      }
      if (items.length > 4) {
        return 'Mastodon allows up to 4 images per post.';
      }
    }
    return true;
  }

  maxLength() {
    return 500;
  }

  override handleErrors(
    body: string,
    status: number
  ):
    | { type: 'refresh-token' | 'bad-body' | 'retry'; value: string }
    | undefined {
    if (body.includes('Your login is currently disabled')) {
      return {
        type: 'refresh-token',
        value: 'Your login is currently disabled',
      };
    }

    return undefined;
  }

  async refreshToken(refreshToken: string): Promise<AuthTokenDetails> {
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
  protected generateUrlDynamic(
    customUrl: string,
    state: string,
    clientId: string,
    url: string
  ) {
    return `${customUrl}/oauth/authorize?client_id=${encodeURIComponent(clientId)}&response_type=code&redirect_uri=${encodeURIComponent(
      `${url}/integrations/social/mastodon`
    )}&scope=${this.scopes.join('+')}&state=${state}`;
  }

  // Registers Postra on the server the customer named and returns the keys it
  // gave us; undefined for the server we already have keys for.
  async registerOnServer(
    typed: string
  ): Promise<ClientInformation | undefined> {
    if (String(typed).trim() === this.defaultServer) {
      return undefined;
    }
    const server = mastodonServer(typed);
    if (!server) {
      throw new Error('Not the address of a Mastodon server');
    }
    if (isDefaultMastodon(server)) {
      return undefined;
    }
    const instanceUrl = `https://${server}`;
    const form = new FormData();
    form.append('client_name', 'Postra');
    form.append(
      'redirect_uris',
      `${process.env.FRONTEND_URL}/integrations/social/mastodon`
    );
    form.append('scopes', this.scopes.join(' '));
    form.append('website', process.env.FRONTEND_URL!);
    const answer = await this.httpFetch(`${instanceUrl}/api/v1/apps`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
    const { client_id, client_secret } = answer.ok
      ? await answer.json()
      : ({} as any);
    if (!client_id || !client_secret) {
      throw new Error(`${server} did not register the app: ${answer.status}`);
    }
    return { client_id, client_secret, instanceUrl };
  }

  // The server of a channel being reconnected; undefined for our own.
  serverOfAccount(accountId: string) {
    const url = mastodonUrlOf(accountId);
    return url === defaultMastodonUrl() ? undefined : url;
  }

  async generateAuthUrl(client?: ClientInformation) {
    const state = makeSecureId(6);
    const url = this.generateUrlDynamic(
      client?.instanceUrl || defaultMastodonUrl(),
      state,
      client?.client_id || process.env.MASTODON_CLIENT_ID!,
      process.env.FRONTEND_URL!
    );
    return {
      url,
      codeVerifier: makeSecureId(10),
      state,
    };
  }

  protected async dynamicAuthenticate(
    clientId: string,
    clientSecret: string,
    url: string,
    code: string
  ) {
    const form = new FormData();
    form.append('client_id', clientId);
    form.append('client_secret', clientSecret);
    form.append('code', code);
    form.append('grant_type', 'authorization_code');
    form.append(
      'redirect_uri',
      `${process.env.FRONTEND_URL}/integrations/social/mastodon`
    );
    form.append('scope', this.scopes.join(' '));

    const tokenInformation = await (
      await this.fetch(`${url}/oauth/token`, {
        method: 'POST',
        body: form,
      })
    ).json();

    const personalInformation = await (
      await this.fetch(`${url}/api/v1/accounts/verify_credentials`, {
        headers: {
          Authorization: `Bearer ${tokenInformation.access_token}`,
        },
      })
    ).json();

    // Any server may answer here, with anything.
    if (!/^[\w-]{1,64}$/.test(String(personalInformation?.id ?? ''))) {
      throw new Error('The server did not say whose account this is');
    }

    const server = new URL(url).hostname;
    const elsewhere = !isDefaultMastodon(server);

    return {
      id: elsewhere
        ? `${personalInformation.id}@${server}`
        : personalInformation.id,
      name: personalInformation.display_name || personalInformation.acct,
      accessToken: tokenInformation.access_token,
      refreshToken: 'null',
      expiresIn: dayjs().add(100, 'years').unix() - dayjs().unix(),
      picture: personalInformation?.avatar || '',
      username: elsewhere
        ? `${personalInformation.username}@${server}`
        : personalInformation.username,
    };
  }

  async authenticate(
    params: {
      code: string;
      codeVerifier: string;
      refresh?: string;
    },
    client?: ClientInformation
  ) {
    return this.dynamicAuthenticate(
      client?.client_id || process.env.MASTODON_CLIENT_ID!,
      client?.client_secret || process.env.MASTODON_CLIENT_SECRET!,
      client?.instanceUrl || defaultMastodonUrl(),
      params.code
    );
  }

  async uploadFile(
    instanceUrl: string,
    fileUrl: string,
    accessToken: string,
    alt?: string
  ) {
    const form = new FormData();
    // SSRF-guarded: fileUrl comes from client-controlled media path
    form.append('file', new Blob([(await fetchMediaBuffer(fileUrl)) as Uint8Array<ArrayBuffer>]));
    if (alt) {
      form.append('description', alt);
    }
    const media = await (
      await this.fetch(`${instanceUrl}/api/v1/media`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        body: form,
      })
    ).json();
    return media.id;
  }

  async dynamicPost(
    id: string,
    accessToken: string,
    url: string,
    postDetails: PostDetails[]
  ): Promise<PostResponse[]> {
    const [firstPost] = postDetails;

    const uploadFiles = await Promise.all(
      firstPost?.media?.map((media) =>
        this.uploadFile(url, media.path, accessToken, media.alt)
      ) || []
    );

    const form = new FormData();
    form.append('status', firstPost.message);
    form.append('visibility', visibilityOf(firstPost.settings));
    if (uploadFiles.length) {
      for (const file of uploadFiles) {
        form.append('media_ids[]', file);
      }
    }

    const post = await (
      await this.fetch(`${url}/api/v1/statuses`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        body: form,
      })
    ).json();

    return [
      {
        id: firstPost.id,
        postId: post.id,
        releaseURL: `${url}/statuses/${post.id}`,
        status: 'completed',
      },
    ];
  }

  async dynamicComment(
    id: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    url: string,
    postDetails: PostDetails[]
  ): Promise<PostResponse[]> {
    const [commentPost] = postDetails;
    const replyToId = lastCommentId || postId;

    const uploadFiles = await Promise.all(
      commentPost?.media?.map((media) =>
        this.uploadFile(url, media.path, accessToken, media.alt)
      ) || []
    );

    const form = new FormData();
    form.append('status', commentPost.message);
    // A reply is seen by the same people as the post it answers.
    form.append('visibility', visibilityOf(commentPost.settings));
    form.append('in_reply_to_id', replyToId);
    if (uploadFiles.length) {
      for (const file of uploadFiles) {
        form.append('media_ids[]', file);
      }
    }

    const post = await (
      await this.fetch(`${url}/api/v1/statuses`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        body: form,
      })
    ).json();

    return [
      {
        id: commentPost.id,
        postId: post.id,
        releaseURL: `${url}/statuses/${post.id}`,
        status: 'completed',
      },
    ];
  }

  // Statistics of one post (status) from the instance: favourites, boosts
  // and replies. Read without the channel's token: Postra asks Mastodon only
  // for write scopes, and a GET with that token is refused (read:statuses),
  // while a public or unlisted status reads without one.
  async postAnalytics(
    integrationId: string,
    accessToken: string,
    postId: string,
    fromDate: number
  ): Promise<AnalyticsData[]> {
    const today = dayjs().format('YYYY-MM-DD');
    try {
      const res = await this.httpFetch(
        `${mastodonUrlOf(integrationId)}/api/v1/statuses/${encodeURIComponent(postId)}`,
        { signal: AbortSignal.timeout(10_000) }
      );
      if (!res.ok) {
        return [];
      }
      const status = await res.json();
      return (
        [
          ['Favourites', status?.favourites_count],
          ['Boosts', status?.reblogs_count],
          ['Replies', status?.replies_count],
        ] as const
      )
        .filter(([, value]) => typeof value === 'number')
        .map(([label, value]) => ({
          label,
          percentageChange: 0,
          data: [{ total: String(value), date: today }],
        }));
    } catch {
      return [];
    }
  }

  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails[]
  ): Promise<PostResponse[]> {
    return this.dynamicPost(
      id,
      accessToken,
      mastodonUrlOf(id),
      postDetails
    );
  }

  async comment(
    id: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]> {
    return this.dynamicComment(
      id,
      postId,
      lastCommentId,
      accessToken,
      mastodonUrlOf(id),
      postDetails
    );
  }
}

// Who can see it (K32): the composer's choice, public when there is none.
const visibilityOf = (settings: any) =>
  (MASTODON_VISIBILITY as readonly string[]).includes(settings?.visibility)
    ? settings.visibility
    : 'public';
