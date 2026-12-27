import { currentMarket } from '@gitroom/helpers/market/market';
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
  notificationMailHtml,
  NotificationService,
} from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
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

// The sign on a post in the calendar and the editor.
export type PostReviewBadge = {
  postId: string;
  status: 'PENDING' | 'APPROVED' | 'CHANGES_REQUESTED';
  reviewerName: string | null;
  note: string | null;
};

@Injectable()
export class PostReviewService {
  private readonly _log = new Logger(PostReviewService.name);

  constructor(
    private _prisma: PrismaService,
    private _postsService: PostsService,
    private _integrationManager: IntegrationManager,
    private _notificationService: NotificationService
  ) {}

  /**
   * A new link for the post's thread. The key is returned once and only its
   * hash is kept. Links made earlier keep working (the author may have sent
   * one already and opens the window again); "Turn off link" turns off every
   * link of the post.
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
    const review = await this._prisma.postReview.create({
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
    return { ...review, token };
  }

  /**
   * For the author: the latest answer of the client on any link of the post
   * (or that one is still waiting), and whether it still counts.
   */
  async latest(orgId: string, postId: string) {
    const first = await this.firstPost(orgId, postId);
    const reviews = await this._prisma.postReview.findMany({
      where: { organizationId: orgId, postId: first.id },
      orderBy: [{ decidedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      take: 1,
      select: {
        status: true,
        reviewerName: true,
        note: true,
        decidedAt: true,
        contentHash: true,
        revokedAt: true,
        expiresAt: true,
      },
    });
    const review = reviews[0];
    if (!review) {
      return { review: null };
    }
    const chain = await this._postsService.getPostsRecursively(
      first.id,
      false,
      orgId
    );
    const { contentHash, ...rest } = review;
    return {
      review: { ...rest, changed: contentHash !== reviewContentHash(chain) },
    };
  }

  /**
   * For the calendar: what the client said (or that one is still to answer)
   * about every post that has not gone out. A post without a link, or with
   * only dead links and no answer that still counts, is not on the list.
   */
  async upcoming(orgId: string): Promise<PostReviewBadge[]> {
    const reviews = await this._prisma.postReview.findMany({
      where: {
        organizationId: orgId,
        post: { deletedAt: null, state: { in: ['DRAFT', 'QUEUE'] } },
      },
      orderBy: [{ decidedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      take: 1000,
      select: {
        postId: true,
        status: true,
        reviewerName: true,
        note: true,
        contentHash: true,
        revokedAt: true,
        expiresAt: true,
        post: { select: { group: true } },
      },
    });
    if (!reviews.length) {
      return [];
    }
    const parts = await this._prisma.post.findMany({
      where: {
        organizationId: orgId,
        deletedAt: null,
        group: { in: [...new Set(reviews.map((r) => r.post.group))] },
      },
      select: {
        id: true,
        integrationId: true,
        content: true,
        image: true,
        parentPostId: true,
      },
    });
    const byId = new Map(parts.map((p) => [p.id, p] as const));
    const byParent = new Map(parts.map((p) => [p.parentPostId, p] as const));
    const seen = new Set<string>();
    const badges: PostReviewBadge[] = [];
    for (const review of reviews) {
      const first = byId.get(review.postId);
      if (!first || seen.has(review.postId)) {
        continue;
      }
      const thread = [first];
      for (let next = byParent.get(first.id); next; next = byParent.get(next.id)) {
        thread.push(next);
      }
      const waiting =
        review.status === 'PENDING' ||
        review.contentHash !== reviewContentHash(thread);
      if (waiting && (review.revokedAt || review.expiresAt.getTime() <= Date.now())) {
        continue;
      }
      // Only now: a dead link must not hide a live one behind it.
      seen.add(review.postId);
      badges.push({
        postId: review.postId,
        status: waiting ? 'PENDING' : review.status,
        reviewerName: waiting ? null : review.reviewerName,
        note: waiting ? null : review.note,
      });
    }
    return badges;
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

  // Every link of the post the given one belongs to.
  async revoke(orgId: string, reviewId: string) {
    const review = await this._prisma.postReview.findFirst({
      where: { id: reviewId, organizationId: orgId },
      select: { postId: true },
    });
    if (!review) {
      throw new NotFoundException('Link not found');
    }
    const { count } = await this._prisma.postReview.updateMany({
      where: { organizationId: orgId, postId: review.postId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { id: reviewId, revoked: count };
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

    // The thread's posts stay locked from the check to the write: an edit
    // saved meanwhile waits, and one saved just before is seen here, so an
    // approval never stands for text the client did not read.
    const saved = await this._prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        {
          id: string;
          integrationId: string;
          content: string;
          image: string | null;
          parentPostId: string | null;
          state: string;
        }[]
      >`SELECT "id", "integrationId", "content", "image", "parentPostId", "state"
        FROM "Post"
        WHERE "organizationId" = ${row.organizationId}
          AND "group" = ${post.group}
          AND "deletedAt" IS NULL
        FOR UPDATE`;
      const first = rows.find((r) => r.id === post.id);
      if (!first || first.state === 'PUBLISHED') {
        return 'published' as const;
      }
      const byParent = new Map(rows.map((r) => [r.parentPostId, r] as const));
      const thread = [first];
      for (let next = byParent.get(first.id); next; next = byParent.get(next.id)) {
        thread.push(next);
      }
      if (reviewContentHash(thread) !== body.version) {
        return 'changed' as const;
      }
      const { count } = await tx.postReview.updateMany({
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
      return count ? ('saved' as const) : ('raced' as const);
    });
    if (saved === 'published' || saved === 'changed') {
      const fresh = await this.open(token);
      throw new ConflictException({
        code: saved,
        review: fresh ? this.toView(fresh) : null,
      });
    }
    if (saved === 'raced') {
      // Someone answered in between (a double click, a second tab).
      return this.view(token);
    }

    const queued = await this.applyToQueue(
      row.organizationId,
      post,
      approve,
      row.scheduleOnApproval,
      capFor
    );
    await this.tellAuthor(row.organizationId, post.id, this.toView(open).platform, {
      approve,
      name,
      note,
      authorId: row.createdById,
      publishDate: post.publishDate,
      timePassed:
        approve &&
        row.scheduleOnApproval &&
        !queued &&
        new Date(post.publishDate).getTime() <= Date.now(),
    });
    return this.view(token);
  }

  // In the app and on the phone for the workspace, and one mail to whoever
  // made the link: they are the one waiting for this answer.
  private async tellAuthor(
    orgId: string,
    postId: string,
    platform: string,
    answer: {
      approve: boolean;
      name: string | null;
      note: string | null;
      timePassed: boolean;
      authorId: string;
      publishDate: Date;
    }
  ) {
    const who = answer.name || 'Your client';
    const message = answer.timePassed
      ? `Your post for ${platform} was approved, but its time has passed. Pick a new time.`
      : answer.approve
      ? `${who} approved your post for ${platform}.`
      : `${who} asked for changes to your post for ${platform}: "${answer.note ?? ''}"`;
    try {
      await this._notificationService.inAppNotification(
        orgId,
        answer.approve ? 'Post approved' : 'Changes asked',
        message,
        false,
        false,
        answer.approve && !answer.timePassed ? 'success' : 'info',
        undefined,
        postId
      );
    } catch (err) {
      this._log.log(`review answer for post ${postId} not notified: ${(err as Error).message}`);
    }
    try {
      await this.mailAuthor(orgId, platform, message, answer);
    } catch (err) {
      this._log.log(`review answer for post ${postId} not mailed: ${(err as Error).message}`);
    }
  }

  // Someone who turned off the mails about posts that went well gets none for
  // an approval; a request for changes needs them, so it always comes. A
  // person no longer in the workspace gets nothing.
  private async mailAuthor(
    orgId: string,
    platform: string,
    message: string,
    answer: { approve: boolean; timePassed: boolean; authorId: string; publishDate: Date }
  ) {
    const author = await this._prisma.userOrganization.findFirst({
      where: { organizationId: orgId, userId: answer.authorId, disabled: false },
      select: { user: { select: { email: true, sendSuccessEmails: true } } },
    });
    if (
      !author ||
      (answer.approve && !answer.timePassed && !author.user.sendSuccessEmails)
    ) {
      return;
    }
    const date = new Date(answer.publishDate).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      timeZone: currentMarket().timeZone,
    });
    await this._notificationService.sendEmail(
      author.user.email,
      `${answer.approve ? 'Post approved' : 'Changes asked'}: ${platform}, ${date}`,
      notificationMailHtml(message),
      undefined,
      orgId
    );
  }

  // An approval with "Schedule it when approved" puts the draft in the queue
  // at its time; a time already past is left for the author to choose again,
  // so nothing goes out at once by surprise. A request for changes takes the
  // post out of the queue whatever the switch says: it must not go out as it
  // is. Returns whether the post is in the queue now.
  private async applyToQueue(
    orgId: string,
    post: { id: string; state: string; publishDate: Date },
    approve: boolean,
    scheduleOnApproval: boolean,
    capFor: (orgId: string) => Promise<PostCap | undefined>
  ) {
    try {
      if (approve && scheduleOnApproval && post.state === 'DRAFT') {
        if (new Date(post.publishDate).getTime() <= Date.now()) {
          return false;
        }
        await this._postsService.changePostStatus(
          orgId,
          post.id,
          'schedule',
          false,
          await capFor(orgId)
        );
        return true;
      }
      if (!approve && post.state === 'QUEUE') {
        await this._postsService.changePostStatus(orgId, post.id, 'draft');
        return false;
      }
      return post.state === 'QUEUE';
    } catch (err) {
      // The answer is saved either way; the post stays as it was (a full
      // monthly allowance, for example) and the author schedules it.
      this._log.log(
        `review ${approve ? 'approval' : 'changes'} left post ${post.id} as ${post.state}: ${(err as Error).message}`
      );
      return post.state === 'QUEUE';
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
