import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import { PrismaService } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { PostCap } from '@gitroom/nestjs-libraries/database/prisma/posts/post.cap';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import {
  REVIEW_NAME_MAX,
  REVIEW_NOTE_MAX,
} from '@gitroom/nestjs-libraries/dtos/posts/post-review.dto';

export const REVIEW_LINK_DAYS = 30;

type ThreadPart = {
  integrationId: string;
  content: string;
  image: string | null;
};

// What the client approves: the text and the pictures of every part of the
// thread, and the channel it goes to. The time is left out on purpose: moving
// an approved post to another hour keeps the approval.
export const reviewContentHash = (parts: ThreadPart[]) =>
  createHash('sha256')
    .update(
      JSON.stringify(
        parts.map((p) => [p.integrationId, p.content, p.image ?? null])
      )
    )
    .digest('hex');

const media = (image: string | null) => {
  try {
    const list = JSON.parse(image || '[]');
    return Array.isArray(list)
      ? list
          .filter((m) => typeof m?.path === 'string')
          .map((m) => ({
            path: m.path as string,
            alt: typeof m.alt === 'string' ? (m.alt as string) : '',
            thumbnail:
              typeof m.thumbnail === 'string' ? (m.thumbnail as string) : '',
          }))
      : [];
  } catch {
    return [];
  }
};

// Only what the client's page shows.
export type PostReviewView = {
  workspace: string;
  platform: string;
  // For the platform's icon (/icons/platforms/<id>.png).
  providerIdentifier: string;
  channel: { name: string; picture: string | null };
  publishDate: Date;
  posts: { content: string; media: ReturnType<typeof media> }[];
  status: 'PENDING' | 'APPROVED' | 'CHANGES_REQUESTED';
  reviewerName: string | null;
  note: string | null;
  scheduleOnApproval: boolean;
  // The post went out: the answer can no longer change.
  published: boolean;
  // The post is in the queue and goes out at publishDate.
  queued: boolean;
  // The post is not what the client last saw (or was sent).
  changed: boolean;
  version: string;
};

@Injectable()
export class PostReviewService {
  private readonly _log = new Logger(PostReviewService.name);

  constructor(
    private _prisma: PrismaService,
    private _postsService: PostsService,
    private _integrationManager: IntegrationManager
  ) {}

  /**
   * A new link for the post's thread. The key is returned once and only its
   * hash is kept; the link turns off any earlier link of the same post, so
   * "Turn off link" always covers every link the author can still see.
   */
  async create(
    orgId: string,
    userId: string,
    postId: string,
    scheduleOnApproval: boolean
  ) {
    const first = await this.firstPost(orgId, postId);
    if (first.state === 'PUBLISHED') {
      throw new BadRequestException('This post is already published.');
    }
    const chain = await this._postsService.getPostsRecursively(
      first.id,
      false,
      orgId
    );
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(
      Date.now() + REVIEW_LINK_DAYS * 24 * 60 * 60 * 1000
    );
    const review = await this._prisma.$transaction(async (tx) => {
      await tx.postReview.updateMany({
        where: { organizationId: orgId, postId: first.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return tx.postReview.create({
        data: {
          organizationId: orgId,
          postId: first.id,
          createdById: userId,
          tokenHash: AuthService.lookupHash(token),
          contentHash: reviewContentHash(chain),
          scheduleOnApproval,
          expiresAt,
        },
        select: { id: true, expiresAt: true, scheduleOnApproval: true },
      });
    });
    return { ...review, token };
  }

  async setScheduleOnApproval(
    orgId: string,
    reviewId: string,
    scheduleOnApproval: boolean
  ) {
    const { count } = await this._prisma.postReview.updateMany({
      where: { id: reviewId, organizationId: orgId, revokedAt: null },
      data: { scheduleOnApproval },
    });
    if (!count) {
      throw new NotFoundException('Link not found');
    }
    return { id: reviewId, scheduleOnApproval };
  }

  async revoke(orgId: string, reviewId: string) {
    const { count } = await this._prisma.postReview.updateMany({
      where: { id: reviewId, organizationId: orgId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (!count) {
      throw new NotFoundException('Link not found');
    }
    return { id: reviewId, revoked: true };
  }

  async view(token: string): Promise<PostReviewView> {
    const open = await this.open(token);
    if (!open) {
      throw new NotFoundException('Link not found');
    }
    return this.toView(open);
  }

  /**
   * The client's answer. It is written only if the link is still valid and
   * the post is the one the client read (`version`), and only over the row as
   * it was read, so a double click or two tabs answer once: the post is put
   * in the queue at most once.
   */
  async answer(
    token: string,
    body: {
      version: string;
      decision: 'approve' | 'changes';
      name?: string;
      note?: string;
    },
    capFor: (orgId: string) => Promise<PostCap | undefined>
  ): Promise<PostReviewView> {
    const open = await this.open(token);
    if (!open) {
      throw new NotFoundException('Link not found');
    }
    const { row, chain } = open;
    const post = chain[0];
    if (post.state === 'PUBLISHED') {
      throw new ConflictException({
        code: 'published',
        review: this.toView(open),
      });
    }
    const current = reviewContentHash(chain);
    if (body.version !== current) {
      throw new ConflictException({
        code: 'changed',
        review: this.toView(open),
      });
    }

    const approve = body.decision === 'approve';
    if (approve && row.status === 'APPROVED' && row.contentHash === current) {
      return this.toView(open);
    }
    const name = body.name?.trim().slice(0, REVIEW_NAME_MAX) || null;
    const note = approve
      ? null
      : body.note?.trim().slice(0, REVIEW_NOTE_MAX) || null;
    const { count } = await this._prisma.postReview.updateMany({
      where: {
        id: row.id,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        status: row.status,
        contentHash: row.contentHash,
        updatedAt: row.updatedAt,
      },
      data: {
        status: approve ? 'APPROVED' : 'CHANGES_REQUESTED',
        contentHash: current,
        reviewerName: name,
        note,
        decidedAt: new Date(),
      },
    });
    if (!count) {
      // Someone answered in between (a double click, a second tab).
      return this.view(token);
    }

    if (row.scheduleOnApproval) {
      await this.applyToQueue(row.organizationId, post, approve, capFor);
    }
    return this.view(token);
  }

  // "Schedule it when approved": an approval puts the draft in the queue at
  // its time; a request for changes takes it out again before it goes out.
  // A time already past is left for the author to choose again, so nothing
  // goes out at once by surprise.
  private async applyToQueue(
    orgId: string,
    post: { id: string; state: string; publishDate: Date },
    approve: boolean,
    capFor: (orgId: string) => Promise<PostCap | undefined>
  ) {
    try {
      if (approve && post.state === 'DRAFT') {
        if (new Date(post.publishDate).getTime() <= Date.now()) {
          return;
        }
        await this._postsService.changePostStatus(
          orgId,
          post.id,
          'schedule',
          false,
          await capFor(orgId)
        );
      } else if (!approve && post.state === 'QUEUE') {
        await this._postsService.changePostStatus(orgId, post.id, 'draft');
      }
    } catch (err) {
      // The answer is saved either way; the post stays as it was (a full
      // monthly allowance, for example) and the author schedules it.
      this._log.log(
        `review ${approve ? 'approval' : 'changes'} left post ${post.id} as ${post.state}: ${(err as Error).message}`
      );
    }
  }

  private async firstPost(orgId: string, postId: string) {
    const post = await this._prisma.post.findFirst({
      where: { id: postId, organizationId: orgId, deletedAt: null },
      select: { id: true, group: true, parentPostId: true, state: true },
    });
    if (!post) {
      throw new NotFoundException('Post not found');
    }
    if (!post.parentPostId) {
      return post;
    }
    const first = await this._prisma.post.findFirst({
      where: {
        organizationId: orgId,
        group: post.group,
        parentPostId: null,
        deletedAt: null,
      },
      select: { id: true, group: true, parentPostId: true, state: true },
    });
    if (!first) {
      throw new NotFoundException('Post not found');
    }
    return first;
  }

  // A wrong, expired or turned-off key, and a post or channel deleted since,
  // all look the same from outside.
  private async open(token: string) {
    if (!token) {
      return null;
    }
    const row = await this._prisma.postReview.findUnique({
      where: { tokenHash: AuthService.lookupHash(token) },
      include: { organization: { select: { name: true } } },
    });
    if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    const chain = await this._postsService.getPostsRecursively(
      row.postId,
      true,
      row.organizationId
    );
    if (!chain.length || !chain[0].integration || chain[0].integration.deletedAt) {
      return null;
    }
    return { row, chain };
  }

  private toView({
    row,
    chain,
  }: NonNullable<Awaited<ReturnType<PostReviewService['open']>>>): PostReviewView {
    const post = chain[0];
    const integration = post.integration!;
    const version = reviewContentHash(chain);
    return {
      workspace: row.organization.name,
      platform:
        this._integrationManager.getSocialIntegration(
          integration.providerIdentifier
        )?.name ?? integration.providerIdentifier,
      providerIdentifier: integration.providerIdentifier,
      channel: { name: integration.name, picture: integration.picture ?? null },
      publishDate: post.publishDate,
      posts: chain.map((p) => ({ content: p.content, media: media(p.image) })),
      status: row.status,
      reviewerName: row.reviewerName,
      note: row.note,
      scheduleOnApproval: row.scheduleOnApproval,
      published: post.state === 'PUBLISHED',
      queued: post.state === 'QUEUE',
      changed: row.contentHash !== version,
      version,
    };
  }
}
