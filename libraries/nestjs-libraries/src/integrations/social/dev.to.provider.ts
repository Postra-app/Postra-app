import {
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { SocialAbstract } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import dayjs from 'dayjs';
import { Integration } from '@prisma/client';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { DevToSettingsDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/dev.to.settings.dto';
import { Tool } from '@gitroom/nestjs-libraries/integrations/tool.decorator';

// DEV (Forem) API v1: every call names the version in `accept`; without it
// the request is served by the deprecated v0 (developers.forem.com/api).
export const foremHeaders = (apiKey: string) => ({
  'api-key': apiKey,
  accept: 'application/vnd.forem.api-v1+json',
});

// Pictures and videos added to the post in the composer, after the text.
// DEV takes pictures by address in Markdown; it has no video upload, so a
// video goes as a link. The address is the public one (`url`): with local
// storage `path` is a file on this server. Every attachment arrives marked
// as an image, so a video is told by its file (MP4 is the one video type).
export const markdownAttachments = (
  media: { type?: string; path?: string; url?: string; alt?: string }[] = []
) =>
  media
    .map((m) => ({ ...m, address: m?.url || m?.path }))
    .filter((m) => m.address)
    .map((m) =>
      m.type === 'video' || /\.mp4(\?|$)/i.test(m.address!)
        ? `[Video](${m.address})`
        : `![${(m.alt || '').replace(/([\[\]\\])/g, '\\$1')}](${m.address})`
    );

// A post's paragraphs arrive one per line. Markdown reads lines that follow
// each other as one paragraph, so they get a blank line between them. List
// items stay together, and a fenced code block is left as it was written.
export const markdownParagraphs = (text: string) => {
  const out: string[] = [];
  let fenced = false;
  let previous = '';
  for (const line of (text || '').split('\n')) {
    const fence = /^\s*(```|~~~)/.test(line);
    if (fenced) {
      out.push(line);
      if (fence) {
        fenced = false;
        previous = line;
      }
      continue;
    }
    if (!line.trim()) {
      continue;
    }
    const item = /^\s*([-*+]|\d+\.)\s/;
    if (out.length && !(item.test(line) && item.test(previous))) {
      out.push('');
    }
    out.push(line);
    previous = line;
    fenced = fence;
  }
  return out.join('\n');
};

export class DevToProvider extends SocialAbstract implements SocialProvider {
  override maxConcurrentJob = 3; // Dev.to has moderate publishing limits
  identifier = 'devto';
  name = 'Dev.to';
  isBetweenSteps = false;
  editor = 'markdown' as const;
  scopes = [] as string[];
  maxLength() {
    return 100000;
  }
  dto = DevToSettingsDto;

  async generateAuthUrl() {
    const state = makeSecureId(6);
    return {
      url: state,
      codeVerifier: makeSecureId(10),
      state,
    };
  }

  override handleErrors(body: string) {
    if (body.indexOf('Canonical url has already been taken') > -1) {
      return {
        type: 'bad-body' as const,
        value: 'Canonical URL already exists',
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

  async customFields() {
    return [
      {
        key: 'apiKey',
        label: 'API key',
        validation: `/^.{3,}$/`,
        type: 'password' as const,
      },
    ];
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }) {
    const body = JSON.parse(Buffer.from(params.code, 'base64').toString());
    try {
      const { name, id, profile_image, username } = await (
        await fetch('https://dev.to/api/users/me', {
          headers: foremHeaders(body.apiKey),
        })
      ).json();

      return {
        refreshToken: '',
        expiresIn: dayjs().add(100, 'years').unix() - dayjs().unix(),
        accessToken: body.apiKey,
        id,
        name,
        picture: profile_image || '',
        username,
      };
    } catch (err) {
      return 'Invalid credentials';
    }
  }

  @Tool({ description: 'Tag list', dataSchema: [] })
  async tags(token: string) {
    const tags = await (
      await fetch('https://dev.to/api/tags?per_page=1000&page=1', {
        headers: foremHeaders(token),
      })
    ).json();

    return tags.map((p: any) => ({ value: p.id, label: p.name }));
  }

  @Tool({ description: 'Organization list', dataSchema: [] })
  async organizations(token: string) {
    const orgs = await (
      await fetch('https://dev.to/api/articles/me/all?per_page=1000', {
        headers: foremHeaders(token),
      })
    ).json();

    const allOrgs: string[] = [
      ...new Set(
        orgs
          .flatMap((org: any) => org?.organization?.username)
          .filter((f: string) => f)
      ),
    ] as string[];
    const fullDetails = await Promise.all(
      allOrgs.map(async (org: string) => {
        return (
          await fetch(`https://dev.to/api/organizations/${org}`, {
            headers: foremHeaders(token),
          })
        ).json();
      })
    );

    return fullDetails.map((org: any) => ({
      id: org.id,
      name: org.name,
      username: org.username,
    }));
  }

  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const { settings } = postDetails?.[0] || { settings: {} };
    const { id: postId, url } = await (
      await this.fetch(`https://dev.to/api/articles`, {
        method: 'POST',
        body: JSON.stringify({
          article: {
            title: settings.title,
            body_markdown: [
              markdownParagraphs(postDetails?.[0].message),
              ...markdownAttachments(postDetails?.[0].media),
            ]
              .filter(Boolean)
              .join('\n\n'),
            published: true,
            ...(settings?.main_image?.path
              ? { main_image: settings?.main_image?.path }
              : {}),
            // At most 4, as an array. The v1 documentation shows one
            // comma-separated string, but the server permits only an array
            // and drops a string without an error: the article then has no
            // tags (seen on a live article).
            tags: (settings?.tags || [])
              .map((t: any) => t.label)
              .filter(Boolean)
              .slice(0, 4),
            // An integer in v1; the setting holds it as a string.
            ...(settings.organization
              ? { organization_id: Number(settings.organization) }
              : {}),
            ...(settings.canonical
              ? { canonical_url: settings.canonical }
              : {}),
          },
        }),
        headers: {
          'Content-Type': 'application/json',
          ...foremHeaders(accessToken),
        },
      })
    ).json();

    return [
      {
        id: postDetails?.[0].id,
        status: 'completed',
        postId: String(postId),
        releaseURL: url,
      },
    ];
  }
}
