import { Logger } from '@nestjs/common';
import {
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { BadBody, SocialAbstract } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import dayjs from 'dayjs';
import { Integration } from '@prisma/client';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { WordpressDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/wordpress.dto';
import slugify from 'slugify';
// import FormData from 'form-data';
import axios from 'axios';
import { Tool } from '@gitroom/nestjs-libraries/integrations/tool.decorator';
import { string } from 'yup';
import { instanceFetch } from '@gitroom/nestjs-libraries/integrations/instance.fetch';
import { assertSafeInstanceUrl } from '@gitroom/nestjs-libraries/dtos/webhooks/webhook.url.validator';
import { fetchMediaBlob } from '@gitroom/nestjs-libraries/media/fetch.media.buffer';
import { readOrFetch } from '@gitroom/helpers/utils/read.or.fetch';
import { fromBuffer } from '@gitroom/nestjs-libraries/upload/file.type';

const escapeAttribute = (value: string) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

export class WordpressProvider
  extends SocialAbstract
  implements SocialProvider
{
  // The site is the customer's own: a redirect from it must not be followed
  // into our network.
  protected override httpFetch = instanceFetch;

  private readonly _logger = new Logger(WordpressProvider.name);
  identifier = 'wordpress';
  name = 'WordPress';
  isBetweenSteps = false;
  editor = 'html' as const;
  scopes = [] as string[];
  override maxConcurrentJob = 5; // WordPress self-hosted typically has generous limits
  dto = WordpressDto;
  maxLength() {
    return 100000;
  }

  async generateAuthUrl() {
    const state = makeSecureId(6);
    return {
      url: state,
      codeVerifier: makeSecureId(10),
      state,
    };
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
  override handleErrors(
    body: string,
    status?: number
  ):
    | { type: 'refresh-token' | 'bad-body' | 'retry'; value: string }
    | undefined {
    // WordPress answers 401 (rest_cannot_create, rest_not_logged_in) when it
    // did not take the application password at all: revoked, replaced or
    // mistyped. That is a reconnect, not a permissions problem; only a 403
    // means the user signed in but may not publish.
    if (status === 401) {
      return {
        type: 'refresh-token',
        value:
          'WordPress did not accept the application password. Reconnect the channel with a new application password.',
      };
    }
    if (body.indexOf('rest_cannot_create') > -1) {
      return {
        type: 'bad-body',
        value: 'The connected WordPress user is not allowed to publish posts',
      };
    }
    return undefined;
  }

  async customFields() {
    return [
      {
        key: 'domain',
        label: 'Domain URL',
        validation: `/^https?:\\/\\/(?:www\\.)?[\\w\\-]+(\\.[\\w\\-]+)+([\\/?#][^\\s]*)?$/`,
        type: 'text' as const,
      },
      {
        key: 'username',
        label: 'Username',
        validation: `/.+/`,
        type: 'text' as const,
      },
      {
        key: 'password',
        label: 'Password',
        validation: `/.+/`,
        type: 'password' as const,
      },
    ];
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }) {
    const body = JSON.parse(Buffer.from(params.code, 'base64').toString()) as {
      domain: string;
      username: string;
      password: string;
    };
    try {
      const domain = await assertSafeInstanceUrl(body.domain, 'wordpress');
      const auth = Buffer.from(`${body.username}:${body.password}`).toString(
        'base64'
      );
      const { id, name, avatar_urls, code } = await (
        await instanceFetch(`${domain}/wp-json/wp/v2/users/me`, {
          headers: {
            Authorization: `Basic ${auth}`,
          },
        })
      ).json();

      if (code) {
        throw "Invalid credentials";
      }

      const biggestImage = Object.entries(avatar_urls || {}).reduce(
        (all, current) => {
          if (all > Number(current[0])) {
            return all;
          }
          return Number(current[0]);
        },
        0
      );

      return {
        refreshToken: '',
        expiresIn: dayjs().add(100, 'years').unix() - dayjs().unix(),
        accessToken: params.code,
        id: body.domain + '_' + id,
        name,
        picture: avatar_urls?.[String(biggestImage)] || '',
        username: body.username,
      };
    } catch (err) {
      this._logger.warn(`WordPress login failed: ${(err as Error)?.message ?? err}`);
      return 'Invalid credentials';
    }
  }

  @Tool({
    description: 'Get list of post types',
    dataSchema: [],
  })
  async postTypes(token: string) {
    const body = JSON.parse(Buffer.from(token, 'base64').toString()) as {
      domain: string;
      username: string;
      password: string;
    };

    const domain = await assertSafeInstanceUrl(body.domain, 'wordpress');
    const auth = Buffer.from(`${body.username}:${body.password}`).toString(
      'base64'
    );

    const postTypes = await (
      await this.fetch(`${domain}/wp-json/wp/v2/types`, {
        headers: {
          Authorization: `Basic ${auth}`,
        },
      })
    ).json();

    // Only an object of post types is a list: an error answer or null gave
    // a TypeError or a list of empty ids.
    const isObject = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
    return Object.entries<any>(isObject(postTypes) ? postTypes : {}).reduce((all, [key, value]) => {
      if (
        !isObject(value) ||
        typeof value.rest_base !== 'string' ||
        key.indexOf('wp_') > -1 ||
        key.indexOf('nav_') > -1 ||
        key === 'attachment'
      ) {
        return all;
      }

      all.push({
        id: value.rest_base,
        name: value.name,
      });

      return all;
    }, []);
  }

  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails<WordpressDto>[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const body = JSON.parse(Buffer.from(accessToken, 'base64').toString()) as {
      domain: string;
      username: string;
      password: string;
    };

    const domain = await assertSafeInstanceUrl(body.domain, 'wordpress');
    const auth = Buffer.from(`${body.username}:${body.password}`).toString(
      'base64'
    );

    // The post type goes into the address below, so it must be one of the
    // site's own post types: "settings" would rename the site with the
    // stored login, "posts/42" would overwrite an existing post.
    const type = postDetails?.[0]?.settings?.type;
    const siteTypes: { id: string }[] = await this.postTypes(accessToken);
    if (!type || !siteTypes.some((siteType) => siteType.id === type)) {
      throw new BadBody(
        this.identifier,
        JSON.stringify({ type }),
        '{}',
        `Post type "${type}" does not exist on the connected WordPress site`
      );
    }

    // Into the site's media library, so the post does not depend on
    // Postra's storage. media.path is client-controlled — fetch it through
    // the SSRF-guarded helper (same defence as every other publish-time
    // media fetch, #139).
    // With local storage a composer attachment's path is a file on this
    // server: read from the uploads folder, never fetched.
    const uploadedIds: number[] = [];
    const upload = async (
      path: string
    ): Promise<{ id: number; source_url: string; mime_type?: string }> => {
      const blob = path.startsWith('http')
        ? await fetchMediaBlob(path)
        : await (async () => {
            const bytes = Buffer.from(await readOrFetch(path));
            return new Blob([bytes], {
              type: (await fromBuffer(bytes))?.mime || 'application/octet-stream',
            });
          })();
      const uploaded = await (
        await this.fetch(`${domain}/wp-json/wp/v2/media`, {
          method: 'POST',
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Disposition': `attachment; filename="${path
              .split('/')
              .pop()}"`,
            'Content-Type': blob.type,
          },
          body: Buffer.from(await blob.arrayBuffer()),
        })
      ).json();
      if (uploaded?.id) {
        uploadedIds.push(uploaded.id);
      }
      return uploaded;
    };

    let submitting = false;
    try {
      return await this.publish(domain, auth, postDetails, upload, () => {
        submitting = true;
      });
    } catch (err) {
      // A failed publish must not leave its files in the site's media
      // library: each retry would add another copy. Only when the post is
      // known not to exist: the failure came before the post was sent, or
      // WordPress answered it with a 4xx. A lost connection or a 5xx may
      // follow a post that was created, and deleting its pictures would
      // break it. Attachments cannot be trashed, so the REST API needs
      // force=true. Best effort: the publish error is the one to report.
      const status = (err as { status?: unknown })?.status;
      const refused =
        !submitting ||
        (typeof status === 'number' && status >= 400 && status < 500);
      if (!refused) {
        throw err;
      }
      await Promise.allSettled(
        uploadedIds.map((mediaId) =>
          this.fetch(`${domain}/wp-json/wp/v2/media/${mediaId}?force=true`, {
            method: 'DELETE',
            headers: { Authorization: `Basic ${auth}` },
          })
        )
      );
      throw err;
    }
  }

  private async publish(
    domain: string,
    auth: string,
    postDetails: PostDetails<WordpressDto>[],
    upload: (
      path: string
    ) => Promise<{ id: number; source_url: string; mime_type?: string }>,
    submitting: () => void
  ): Promise<PostResponse[]> {
    let mediaId = '';
    if (postDetails?.[0]?.settings?.main_image?.path) {
      this._logger.debug('Uploading main image to WordPress');
      mediaId = String(
        (await upload(postDetails[0].settings.main_image.path)).id
      );
    }

    // Pictures and videos added to the post in the composer follow the text
    // as image and video blocks.
    let attachments = '';
    for (const item of postDetails?.[0]?.media || []) {
      if (!item?.path) {
        continue;
      }
      const uploaded = await upload(item.path);
      // Every attachment arrives marked as an image; WordPress says what the
      // file is.
      attachments +=
        item.type === 'video' || /^video\//.test(uploaded.mime_type || '')
          ? `<figure class="wp-block-video"><video controls src="${escapeAttribute(
              uploaded.source_url
            )}"></video></figure>`
          : `<figure class="wp-block-image"><img src="${escapeAttribute(
              uploaded.source_url
            )}" alt="${escapeAttribute(item.alt || '')}" class="wp-image-${
              uploaded.id
            }"/></figure>`;
    }

    submitting();
    const submit = await (
      await this.fetch(
        // Checked in post() against the site's own post types.
        `${domain}/wp-json/wp/v2/${postDetails?.[0]?.settings?.type}`,
        {
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/json',
          },
          method: 'POST',
          body: JSON.stringify({
            title: postDetails?.[0]?.settings?.title,
            content: (postDetails?.[0]?.message || '') + attachments,
            slug: slugify(postDetails?.[0]?.settings?.title, {
              lower: true,
              strict: true,
              trim: true,
            }),
            status: 'publish',
            ...(mediaId ? { featured_media: mediaId } : {}),
          }),
        }
      )
    ).json();

    return [
      {
        id: postDetails?.[0].id,
        status: 'completed',
        postId: String(submit.id),
        releaseURL: submit.link,
      },
    ];
  }
}
