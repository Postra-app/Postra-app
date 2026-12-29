import {
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import { makeId } from '@gitroom/nestjs-libraries/services/make.is';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import sharp from 'sharp';
import { lookup } from 'mime-types';
import { readOrFetch } from '@gitroom/helpers/utils/read.or.fetch';
import { hasExtension } from '@gitroom/helpers/utils/has.extension';
import {
  mediaRange,
  MediaRangeUnsupported,
  mediaSize,
} from '@gitroom/nestjs-libraries/media/media.range';
import { timer } from '@gitroom/helpers/utils/timer';
import {
  BadBody,
  ProcessingTimeout,
  SocialAbstract,
  ValidityMedia,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { Integration } from '@prisma/client';
import { PostPlug } from '@gitroom/helpers/decorators/post.plug';
import { LinkedinDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/linkedin.dto';
import imageToPDF from 'image-to-pdf';
import { Readable } from 'stream';
import { Rules } from '@gitroom/nestjs-libraries/chat/rules.description.decorator';
import { markPublishing } from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';

// The Marketing API version of the /rest endpoints. LinkedIn serves a version
// for a year (https://learn.microsoft.com/en-us/linkedin/marketing/versioning);
// 202601 is sunset on 15 January 2027, 202611 is served until November 2027.
export const LINKEDIN_API_VERSION = '202611';

// Creating a comment is the one call that stays on 202306: from later versions
// LinkedIn answers 403 "Not enough permissions to access:
// partnerApiSocialActions.CREATE" to the scopes our profile and Page channels
// have (w_member_social, w_organization_social).
export const LINKEDIN_COMMENT_VERSION = '202306';

const isCommentPhoto = (path?: string) =>
  !hasExtension(path || '', 'mp4') && !hasExtension(path || '', 'pdf');

// Video parts, the same 2 MB the upload used before.
const LINKEDIN_PART = 1024 * 1024 * 2;

// The body of a LinkedIn answer, or an error carrying its status. An outage
// comes back as an HTML page; parsing it as JSON threw a SyntaxError that
// counted as a refused grant and disconnected the channel. With
// the status, a 429/5xx is a passing outage (isTransientRefreshError) and a
// 400/401 a refused grant.
export const linkedinJson = async (res: Response) => {
  if (!res.ok) {
    const err = new Error(`LinkedIn answered ${res.status}`) as Error & {
      status: number;
    };
    err.status = res.status;
    throw err;
  }
  return res.json();
};

@Rules(
  'LinkedIn can have maximum one attachment when selecting video, when choosing a carousel on LinkedIn minimum amount of attachment must be two, and only pictures, if uploading a video, LinkedIn can have only one attachment'
)
export class LinkedinProvider extends SocialAbstract implements SocialProvider {
  identifier = 'linkedin';
  name = 'LinkedIn';
  oneTimeToken = true;

  isBetweenSteps = false;
  scopes = [
    'openid',
    'profile',
    'w_member_social',
    'email',
  ];
  override maxConcurrentJob = 2; // LinkedIn has professional posting limits
  refreshWait = true;
  editor = 'normal' as const;
  // Read by GET /integration-settings and the MCP integrationSchema; without
  // it both said LinkedIn has no settings (the carousel has).
  dto = LinkedinDto;
  maxLength() {
    return 3000;
  }

  override async checkValidity(
    posts: Array<ValidityMedia[]>,
    vals: any
  ): Promise<string | true> {
    const [firstPost, ...restPosts] = posts ?? [];

    if (
      vals?.post_as_images_carousel &&
      ((firstPost?.length ?? 0) < 2 ||
        firstPost?.some((p) => (p?.path?.indexOf?.('mp4') ?? -1) > -1))
    ) {
      return 'Carousel can only be created with 2 or more images and no videos.';
    }

    if (
      (firstPost?.length ?? 0) > 1 &&
      firstPost?.some((p) => (p?.path?.indexOf?.('mp4') ?? -1) > -1)
    ) {
      return 'Can have maximum 1 media when selecting a video.';
    }
    if (restPosts?.some((p) => p?.some((m) => !isCommentPhoto(m?.path)))) {
      return 'A LinkedIn comment can have a photo, but not a video or a document.';
    }
    if (restPosts?.some((p) => (p?.length ?? 0) > 1)) {
      return 'A LinkedIn comment can have one photo.';
    }
    return true;
  }

  // The Comments API requires the text, with a photo too.
  commentWithoutText() {
    return 'A LinkedIn comment needs text.';
  }

  override handleErrors(
    body: string
  ):
    | { type: 'refresh-token' | 'bad-body' | 'retry'; value: string }
    | undefined {
    if (body.indexOf('Unable to obtain activity') > -1) {
      return {
        type: 'retry',
        value: 'Unable to obtain activity',
      };
    }

    if (body.indexOf('resource is forbidden') > -1 || body.indexOf('Service Unavailable') > -1) {
      return {
        type: 'retry',
        value: 'Resource is forbidden',
      };
    }

    return undefined;
  }

  async refreshToken(refresh_token: string): Promise<AuthTokenDetails> {
    const {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in,
    } = await linkedinJson(
      await this.httpFetch('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token,
          client_id: process.env.LINKEDIN_CLIENT_ID!,
          client_secret: process.env.LINKEDIN_CLIENT_SECRET!,
        }),
      })
    );

    // Optional: with the OIDC scopes alone /v2/me answers 403, and the
    // vanity name is a nicety — a good refresh must not fail over it.
    const meResponse = await this.httpFetch('https://api.linkedin.com/v2/me', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });
    const { vanityName } = meResponse.ok
      ? await meResponse.json().catch(() => ({}))
      : ({} as { vanityName?: string });

    const {
      name,
      sub: id,
      picture,
    } = await linkedinJson(
      await this.httpFetch('https://api.linkedin.com/v2/userinfo', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      })
    );

    return {
      id,
      accessToken,
      refreshToken,
      expiresIn: expires_in,
      name,
      picture: picture || '',
      username: vanityName,
    };
  }

  async generateAuthUrl() {
    const state = makeSecureId(6);
    const codeVerifier = makeSecureId(30);
    const url = `https://www.linkedin.com/oauth/v2/authorization?response_type=code&client_id=${
      process.env.LINKEDIN_CLIENT_ID
    }&redirect_uri=${encodeURIComponent(
      `${process.env.FRONTEND_URL}/integrations/social/linkedin`
    )}&state=${state}&scope=${encodeURIComponent(
      this.scopes.join(' ')
      // Google, Apple and passkey sign-in on LinkedIn's page outside desktop
      // and Android browsers (LinkedIn authorization code flow, step 2).
    )}&enable_extended_login=true`;
    return {
      url,
      codeVerifier,
      state,
    };
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }) {
    const body = new URLSearchParams();
    body.append('grant_type', 'authorization_code');
    body.append('code', params.code);
    body.append(
      'redirect_uri',
      `${process.env.FRONTEND_URL}/integrations/social/linkedin${
        params.refresh ? `?refresh=${params.refresh}` : ''
      }`
    );
    body.append('client_id', process.env.LINKEDIN_CLIENT_ID!);
    body.append('client_secret', process.env.LINKEDIN_CLIENT_SECRET!);

    const {
      access_token: accessToken,
      expires_in: expiresIn,
      refresh_token: refreshToken,
      scope,
    } = await (
      await this.httpFetch('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      })
    ).json();

    this.checkScopes(this.scopes, scope);

    const {
      name,
      sub: id,
      picture,
    } = await (
      await this.httpFetch('https://api.linkedin.com/v2/userinfo', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      })
    ).json();

    const { vanityName } = await (
      await this.httpFetch('https://api.linkedin.com/v2/me', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      })
    ).json();

    return {
      id,
      accessToken,
      refreshToken,
      expiresIn,
      name,
      picture,
      username: vanityName,
    };
  }

  async company(token: string, data: { url: string }) {
    const { url } = data;
    const getCompanyVanity = url.match(
      /^https?:\/\/(?:www\.)?linkedin\.com\/company\/([^/]+)\/?$/
    );
    if (!getCompanyVanity || !getCompanyVanity?.length) {
      throw new Error('Invalid LinkedIn company URL');
    }

    const { elements } = await (
      await this.httpFetch(
        `https://api.linkedin.com/v2/organizations?q=vanityName&vanityName=${getCompanyVanity[1]}`,
        {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            'X-Restli-Protocol-Version': '2.0.0',
            'LinkedIn-Version': LINKEDIN_API_VERSION,
            Authorization: `Bearer ${token}`,
          },
        }
      )
    ).json();

    return {
      options: elements.map((e: { localizedName: string; id: string }) => ({
        label: e.localizedName,
        value: `@[${e.localizedName}](urn:li:organization:${e.id})`,
      }))?.[0],
    };
  }

  protected async uploadPicture(
    fileName: string,
    accessToken: string,
    personId: string,
    picture: any,
    type = 'personal' as 'company' | 'personal'
  ) {
    // Determine the appropriate endpoint based on file type
    const isVideo = hasExtension(fileName, 'mp4');
    const isPdf = hasExtension(fileName, 'pdf');

    let endpoint: string;
    if (isVideo) {
      endpoint = 'videos';
    } else if (isPdf) {
      endpoint = 'documents';
    } else {
      endpoint = 'images';
    }

    // A video arrives as its path, not its bytes: each 2 MB part is read from
    // media storage right before its PUT, so the whole file is never in memory
    // (upstream 84bee82b). As a Buffer, not a stream: this.fetch may retry the
    // PUT, and a consumed stream cannot be sent again.
    const videoSize = isVideo ? await mediaSize(fileName) : 0;

    const {
      value: { uploadUrl, image, video, document, uploadInstructions, ...all },
    } = await (
      await this.fetch(
        `https://api.linkedin.com/rest/${endpoint}?action=initializeUpload`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Restli-Protocol-Version': '2.0.0',
            'LinkedIn-Version': LINKEDIN_API_VERSION,
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            initializeUploadRequest: {
              owner:
                type === 'personal'
                  ? `urn:li:person:${personId}`
                  : `urn:li:organization:${personId}`,
              ...(isVideo
                ? {
                    fileSizeBytes: videoSize,
                    uploadCaptions: false,
                    uploadThumbnail: false,
                  }
                : {}),
            },
          }),
        }
      )
    ).json();

    const sendUrlRequest = uploadInstructions?.[0]?.uploadUrl || uploadUrl;
    const finalOutput = video || image || document;

    const etags = [];
    if (isVideo) {
      // Only the Videos API uses multipart chunked uploads. Each 2MB part is
      // PUT separately and the returned etags are passed to finalizeUpload.
      for (let i = 0; i < videoSize; i += LINKEDIN_PART) {
        const end = Math.min(i + LINKEDIN_PART, videoSize) - 1;
        const part = await this.videoPart(fileName, i, end);
        const upload = await this.fetch(
          sendUrlRequest,
          {
            method: 'PUT',
            headers: {
              'X-Restli-Protocol-Version': '2.0.0',
              'LinkedIn-Version': LINKEDIN_API_VERSION,
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/octet-stream',
            },
            body: part as Uint8Array<ArrayBuffer>,
          },
          'linkedin',
          0,
          true
        );

        etags.push(upload.headers.get('etag'));
      }
    } else {
      // Images and documents (PDF carousels) use a single-shot upload URL and
      // must be sent as one PUT of the whole file. Chunking here would send
      // multiple overwriting PUTs to the same URL, leaving LinkedIn with only
      // the final chunk and corrupting anything larger than 2MB.
      await this.fetch(
        sendUrlRequest,
        {
          method: 'PUT',
          headers: {
            'X-Restli-Protocol-Version': '2.0.0',
            'LinkedIn-Version': LINKEDIN_API_VERSION,
            Authorization: `Bearer ${accessToken}`,
            ...(isPdf ? { 'Content-Type': 'application/pdf' } : {}),
          },
          body: picture,
        },
        'linkedin',
        0,
        true
      );
    }

    if (isVideo) {
      await this.fetch(
        'https://api.linkedin.com/rest/videos?action=finalizeUpload',
        {
          method: 'POST',
          body: JSON.stringify({
            finalizeUploadRequest: {
              video,
              uploadToken: '',
              uploadedPartIds: etags,
            },
          }),
          headers: {
            'X-Restli-Protocol-Version': '2.0.0',
            'LinkedIn-Version': LINKEDIN_API_VERSION,
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
        }
      );

      // After finalizing, the video is processed asynchronously. We have to
      // wait until it reaches the AVAILABLE status before attaching it to a
      // post, otherwise LinkedIn rejects the post with a processing error.
      await this.waitForMediaToBeReady(video, accessToken, 'videos');
    } else if (isPdf) {
      // Documents (PDF carousels) are processed asynchronously too and must be
      // AVAILABLE before being attached to a post, otherwise LinkedIn rejects
      // the post or publishes a broken carousel.
      if (type === 'company') {
        // Organization-owned documents can be polled for their status.
        await this.waitForMediaToBeReady(document, accessToken, 'documents');
      } else {
        // A w_member_social (personal) token is write-only for rest/documents
        // and can't perform the GET, so polling would always be forbidden.
        // Give LinkedIn a moment to finish processing before attaching it.
        await timer(10000);
      }
    } else {
      // Images are also processed asynchronously and must be AVAILABLE before
      // being attached to a post.
      if (type === 'company') {
        // Organization-owned images can be polled for their processing status.
        await this.waitForMediaToBeReady(image, accessToken, 'images');
      } else {
        // A w_member_social (personal) token is write-only for rest/images and
        // can't perform the GET, so polling would always be forbidden. Images
        // are quick to process, so we just give LinkedIn a moment before
        // attaching it to the post.
        await timer(10000);
      }
    }

    return finalOutput;
  }

  // Polls the "Get a Video"/"Get an Image" API until the media finishes
  // processing (status === AVAILABLE).
  // videos: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api#get-a-video
  // images: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api#get-a-single-image
  private async waitForMediaToBeReady(
    urn: string,
    accessToken: string,
    type: 'videos' | 'images' | 'documents',
    // 7 min: the whole publish shares a 10-min activity budget, and hitting
    // that budget mid-upload triggers a Temporal retry — the H1 duplicate
    // path. Better to fail cleanly with time to spare.
    maxAttempts = 14,
    intervalMs = 30000
  ): Promise<void> {
    const label =
      type === 'videos' ? 'video' : type === 'documents' ? 'document' : 'image';

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const json = await (
        await this.fetch(
          `https://api.linkedin.com/rest/${type}/${encodeURIComponent(urn)}`,
          {
            method: 'GET',
            headers: {
              'X-Restli-Protocol-Version': '2.0.0',
              'LinkedIn-Version': LINKEDIN_API_VERSION,
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
          }
        )
      ).json();

      const { status, processingFailureReason } = json;

      if (status === 'AVAILABLE') {
        return;
      }

      if (status === 'PROCESSING_FAILED') {
        throw new BadBody(
          this.identifier,
          JSON.stringify(json),
          '{}',
          `LinkedIn ${label} processing failed${
            processingFailureReason ? `: ${processingFailureReason}` : ''
          }`
        );
      }

      // status is PROCESSING or WAITING_UPLOAD, keep polling.
      await timer(intervalMs);
    }

    throw new ProcessingTimeout(
      this.identifier,
      `Timed out waiting for LinkedIn ${label} to be ready`
    );
  }

  protected fixText(text: string) {
    const pattern = /@\[.+?]\(urn:li:organization.+?\)/g;
    const matches = text.match(pattern) || [];
    const splitAll = text.split(pattern);
    const splitTextReformat = splitAll.map((p) => {
      return p
        .replace(/\\/g, '\\\\')
        .replace(/</g, '\\<')
        .replace(/>/g, '\\>')
        .replace(/#/g, '\\#')
        .replace(/~/g, '\\~')
        .replace(/_/g, '\\_')
        .replace(/\|/g, '\\|')
        .replace(/\[/g, '\\[')
        .replace(/]/g, '\\]')
        .replace(/\*/g, '\\*')
        .replace(/\(/g, '\\(')
        .replace(/\)/g, '\\)')
        .replace(/\{/g, '\\{')
        .replace(/}/g, '\\}')
        .replace(/@/g, '\\@');
    });

    const connectAll = splitTextReformat.reduce((all, current) => {
      const match = matches.shift();
      all.push(current);
      if (match) {
        all.push(match);
      }
      return all;
    }, [] as string[]);

    return connectAll.join('');
  }

  private async convertImagesToPdfCarousel(
    postDetails: PostDetails<LinkedinDto>[],
    firstPost: PostDetails<LinkedinDto>
  ): Promise<PostDetails<LinkedinDto>[]> {
    if (!firstPost.media?.length) {
      return postDetails;
    }

    // Fetch all images and get their dimensions
    const images = await Promise.all(
      firstPost.media.map(async (media) => {
        const raw = await readOrFetch(media.path);
        const image = sharp(raw, {
          animated: false,
          limitInputPixels: 100_000_000,
        }).toFormat('jpeg');
        const { width, height } = await image.metadata();
        const buffer = await image.toBuffer();
        return { buffer, width: width || 0, height: height || 0 };
      })
    );

    // Find the largest image by area to use as the PDF page size
    const largest = images.reduce((max, img) =>
      img.width * img.height > max.width * max.height ? img : max
    );

    const imageBuffers = images.map((img) => img.buffer);

    // Create a PDF sized to the largest image; it fills the page,
    // smaller images are fitted and centered within the same dimensions
    const pdfStream = imageToPDF(
      imageBuffers,
      [largest.width, largest.height]
    ) as unknown as Readable;
    const pdfBuffer = await this.streamToBuffer(pdfStream);

    // Replace the first post's media with the single PDF
    const [first, ...rest] = postDetails;
    return [
      {
        ...first,
        media: [
          {
            type: 'image' as const,
            path: 'carousel.pdf',
            buffer: pdfBuffer,
          } as any,
        ],
      },
      ...rest,
    ];
  }

  private async streamToBuffer(stream: Readable): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
  }

  private async videoPart(path: string, start: number, end: number) {
    try {
      return await mediaRange(path, start, end);
    } catch (e) {
      // Storage without range support fails every time: say so, do not retry.
      if (e instanceof MediaRangeUnsupported) {
        throw new BadBody('linkedin-error-upload', '{}', '{}', e.message);
      }
      throw e;
    }
  }

  private async processMediaForPosts(
    postDetails: PostDetails<LinkedinDto>[],
    accessToken: string,
    personId: string,
    type: 'company' | 'personal'
  ): Promise<Record<string, string[]>> {
    const mediaUploads = await Promise.all(
      postDetails.flatMap(
        (post) =>
          post.media?.map(async (media) => {
            let mediaBuffer: Buffer | undefined;

            // Check if media has a buffer (from PDF conversion)
            if (
              media &&
              typeof media === 'object' &&
              'buffer' in media &&
              Buffer.isBuffer(media.buffer)
            ) {
              mediaBuffer = (media as any).buffer;
            } else if (!hasExtension(media.path, 'mp4')) {
              // Videos are read part by part in uploadPicture.
              mediaBuffer = await this.prepareMediaBuffer(media.path);
            }

            const uploadedMediaId = await this.uploadPicture(
              media.path,
              accessToken,
              personId,
              mediaBuffer,
              type
            );

            return {
              id: uploadedMediaId,
              postId: post.id,
            };
          }) || []
      )
    );

    return mediaUploads.reduce((acc, upload) => {
      if (!upload?.id) return acc;

      acc[upload.postId] = acc[upload.postId] || [];
      acc[upload.postId].push(upload.id);
      return acc;
    }, {} as Record<string, string[]>);
  }

  private async prepareMediaBuffer(mediaUrl: string): Promise<Buffer> {
    const isGif = lookup(mediaUrl) === 'image/gif';

    // GIFs pass through untouched (sharp would break animation).
    if (isGif) {
      return Buffer.from(await readOrFetch(mediaUrl));
    }

    // PNG and JPEG (covers both .jpg and .jpeg) keep their original format, so
    // PNG transparency survives instead of being flattened onto black. Anything
    // else (webp, tiff, ...) is still converted, because LinkedIn only accepts
    // JPG/GIF/PNG.
    const keepFormat =
      lookup(mediaUrl) === 'image/png' || lookup(mediaUrl) === 'image/jpeg';

    // Downscale only when needed: fit within a 6000x6000 box (max 36,000,000 px
    // for any aspect ratio, under LinkedIn's 36,152,320-pixel cap), preserving
    // the aspect ratio and never enlarging. The previous fixed 1000px resize
    // upscaled small images and threw away detail on large ones.
    const pipeline = sharp(await readOrFetch(mediaUrl), {
      animated: false,
      limitInputPixels: 100_000_000,
    }).resize({
      width: 6000,
      height: 6000,
      fit: 'inside',
      withoutEnlargement: true,
    });

    return await (keepFormat ? pipeline : pipeline.toFormat('jpeg')).toBuffer();
  }

  private buildPostContent(isPdf: boolean, mediaIds: string[], pdfTitle?: string) {
    if (mediaIds.length === 0) {
      return {};
    }

    if (mediaIds.length === 1) {
      return {
        content: {
          media: {
            ...(isPdf ? { title: pdfTitle || 'slides' } : {}),
            id: mediaIds[0],
          },
        },
      };
    }

    return {
      content: {
        multiImage: {
          images: mediaIds.map((id) => ({ id })),
        },
      },
    };
  }

  private createLinkedInPostPayload(
    id: string,
    type: 'company' | 'personal',
    message: string,
    mediaIds: string[],
    isPdf: boolean,
    pdfTitle?: string
  ) {
    const author =
      type === 'personal' ? `urn:li:person:${id}` : `urn:li:organization:${id}`;

    return {
      author,
      commentary: this.fixText(message),
      visibility: 'PUBLIC',
      distribution: {
        feedDistribution: 'MAIN_FEED',
        targetEntities: [] as string[],
        thirdPartyDistributionChannels: [] as string[],
      },
      ...this.buildPostContent(isPdf, mediaIds, pdfTitle),
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    };
  }

  private async createMainPost(
    id: string,
    accessToken: string,
    firstPost: PostDetails<LinkedinDto>,
    mediaIds: string[],
    type: 'company' | 'personal',
    isPdf: boolean
  ): Promise<string> {
    const pdfTitle = isPdf
      ? firstPost.settings?.carousel_name || 'slides'
      : undefined;

    const postPayload = this.createLinkedInPostPayload(
      id,
      type,
      firstPost.message,
      mediaIds,
      isPdf,
      pdfTitle
    );

    const response = await this.fetch(`https://api.linkedin.com/rest/posts`, {
      method: 'POST',
      headers: {
        'LinkedIn-Version': LINKEDIN_API_VERSION,
        'X-Restli-Protocol-Version': '2.0.0',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(postPayload),
    });

    if (response.status !== 201 && response.status !== 200) {
      throw new BadBody(
        this.identifier,
        '{}',
        JSON.stringify(postPayload),
        'Error posting to LinkedIn'
      );
    }

    return response.headers.get('x-restli-id')!;
  }

  private async createCommentPost(
    id: string,
    accessToken: string,
    post: PostDetails,
    parentPostId: string,
    type: 'company' | 'personal',
    image?: string
  ): Promise<string> {
    const actor =
      type === 'personal' ? `urn:li:person:${id}` : `urn:li:organization:${id}`;

    const response = await this.fetch(
      `https://api.linkedin.com/rest/socialActions/${encodeURIComponent(
        parentPostId
      )}/comments`,
      {
        method: 'POST',
        headers: {
          'LinkedIn-Version': LINKEDIN_COMMENT_VERSION,
          'X-Restli-Protocol-Version': '2.0.0',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          actor,
          object: parentPostId,
          // Plain text: the escaping of post commentary ("little text
          // format") showed in a comment as it was, so a link read
          // utm\\_source and did not open.
          message: {
            text: post.message,
          },
          // Version 202306 takes the photo as a digital media asset. The same id
          // as entity.image, the field of later versions, was a 400 "Comment
          // media object must have either urn or image url, had neither".
          ...(image
            ? {
                content: [
                  {
                    entity: {
                      digitalmediaAsset: image.replace(
                        'urn:li:image:',
                        'urn:li:digitalmediaAsset:'
                      ),
                    },
                  },
                ],
              }
            : {}),
        }),
      }
    );

    const { object } = await response.json();
    return object;
  }

  private createPostResponse(
    postId: string,
    originalPostId: string,
    isMainPost: boolean = false
  ): PostResponse {
    const baseUrl = isMainPost
      ? 'https://www.linkedin.com/feed/update/'
      : 'https://www.linkedin.com/embed/feed/update/';

    return {
      status: 'posted',
      postId,
      id: originalPostId,
      releaseURL: `${baseUrl}${postId}`,
    };
  }

  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails<LinkedinDto>[],
    integration: Integration,
    type = 'personal' as 'company' | 'personal'
  ): Promise<PostResponse[]> {
    let processedPostDetails = postDetails;
    const [firstPost] = postDetails;

    // Check if we should convert images to PDF carousel
    if (firstPost.settings?.post_as_images_carousel) {
      processedPostDetails = await this.convertImagesToPdfCarousel(
        postDetails,
        firstPost
      );
    }

    const [processedFirstPost] = processedPostDetails;

    // Process and upload media for the first post only
    const uploadedMedia = await this.processMediaForPosts(
      [processedFirstPost],
      accessToken,
      id,
      type
    );

    // Get media IDs for the main post
    const mainPostMediaIds = (
      uploadedMedia[processedFirstPost.id] || []
    ).filter(Boolean);

    // Create the main LinkedIn post
    const mainPostId = await this.createMainPost(
      id,
      accessToken,
      processedFirstPost,
      mainPostMediaIds,
      type,
      !!firstPost.settings?.post_as_images_carousel
    );

    // Return response for main post only
    return [this.createPostResponse(mainPostId, processedFirstPost.id, true)];
  }

  async comment(
    id: string,
    postId: string,
    lastCommentId: string | undefined,
    accessToken: string,
    postDetails: PostDetails<LinkedinDto>[],
    integration: Integration,
    type = 'personal' as 'company' | 'personal'
  ): Promise<PostResponse[]> {
    const [commentPost] = postDetails;
    if (!commentPost.message?.trim()) {
      throw new BadBody(this.identifier, '{}', '{}', this.commentWithoutText());
    }

    // The same photo upload as for a post (upload, wait until it is ready);
    // a post scheduled before this check can still hold a video, and then the
    // text goes out alone.
    const photo = commentPost.media?.find((media) => isCommentPhoto(media.path));
    const uploaded = photo
      ? await this.processMediaForPosts(
          [{ ...commentPost, media: [photo] }],
          accessToken,
          id,
          type
        )
      : {};

    const commentPostId = await this.createCommentPost(
      id,
      accessToken,
      commentPost,
      postId,
      type,
      uploaded[commentPost.id]?.[0]
    );

    return [this.createPostResponse(commentPostId, commentPost.id, false)];
  }

  @PostPlug({
    identifier: 'linkedin-add-comment',
    title: 'Add comments by a different account',
    description: 'Add accounts to comment on your post',
    pickIntegration: ['linkedin', 'linkedin-page'],
    fields: [
      {
        name: 'comment',
        description: 'The comment to add to the post',
        type: 'textarea',
        placeholder: 'Enter your comment here',
      },
    ],
  })
  async addComment(
    integration: Integration,
    originalIntegration: Integration,
    postId: string,
    information: any,
    isPersonal = true
  ) {
    // From here the platform may receive it (temporal.heartbeat.ts).
    markPublishing(`${this.identifier} plug`);
    return this.comment(
      integration.internalId,
      postId,
      undefined,
      integration.token,
      [
        {
          id: makeId(10),
          message: information.comment,
          media: [],
          settings: {
            post_as_images_carousel: false,
          },
        },
      ],
      integration,
      isPersonal ? 'personal' : 'company'
    );
  }

  @PostPlug({
    identifier: 'linkedin-repost-post-users',
    title: 'Add Re-posters',
    description: 'Add accounts to repost your post',
    pickIntegration: ['linkedin', 'linkedin-page'],
    fields: [],
  })
  async repostPostUsers(
    integration: Integration,
    originalIntegration: Integration,
    postId: string,
    information: any,
    isPersonal = true
  ) {
    // From here the platform may receive it (temporal.heartbeat.ts).
    markPublishing(`${this.identifier} plug`);
    await this.fetch(`https://api.linkedin.com/rest/posts`, {
      body: JSON.stringify({
        author:
          (isPersonal ? 'urn:li:person:' : `urn:li:organization:`) +
          `${integration.internalId}`,
        commentary: '',
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
        reshareContext: {
          parent: postId,
        },
      }),
      method: 'POST',
      headers: {
        'X-Restli-Protocol-Version': '2.0.0',
        'Content-Type': 'application/json',
        'LinkedIn-Version': LINKEDIN_API_VERSION,
        Authorization: `Bearer ${integration.token}`,
      },
    });
  }

  override async mention(token: string, data: { query: string }) {
    // this.fetch turns an expired token into RefreshToken, so the caller
    // refreshes it; the global fetch left a TypeError (upstream 0b22d994b).
    const { elements } = await (
      await this.fetch(
        `https://api.linkedin.com/v2/organizations?q=vanityName&vanityName=${encodeURIComponent(
          data.query
        )}&projection=(elements*(id,localizedName,logoV2(original~:playableStreams)))`,
        {
          headers: {
            'X-Restli-Protocol-Version': '2.0.0',
            'Content-Type': 'application/json',
            'LinkedIn-Version': LINKEDIN_API_VERSION,
            Authorization: `Bearer ${token}`,
          },
        }
      )
    ).json();

    return elements.map((p: any) => ({
      id: String(p.id),
      label: p.localizedName,
      image:
        p.logoV2?.['original~']?.elements?.[0]?.identifiers?.[0]?.identifier ||
        '',
    }));
  }

  mentionFormat(idOrHandle: string, name: string) {
    return `@[${name.replace('@', '')}](urn:li:organization:${idOrHandle})`;
  }
}
