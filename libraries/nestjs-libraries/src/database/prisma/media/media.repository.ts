import {
  PrismaRepository,
  PrismaService,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SaveMediaInformationDto } from '@gitroom/nestjs-libraries/dtos/media/save.media.information.dto';
import { StudioSpec } from '@gitroom/nestjs-libraries/studio/studio-spec';
import { PostDesignSpec } from '@gitroom/nestjs-libraries/studio/post-design-spec';
import {
  MediaType,
  mediaTypeFromPath,
} from '@gitroom/helpers/utils/media.type';

// An org-scoped update of an id that is not this org's media throws P2025,
// which reached the client as a 500. It is a 404.
const mediaNotFound = (err: any): never => {
  if (err?.code === 'P2025') {
    throw new NotFoundException('Media not found');
  }
  throw err;
};

@Injectable()
export class MediaRepository {
  constructor(private _media: PrismaRepository<'media'>) {}

  saveFile(
    org: string,
    fileName: string,
    filePath: string,
    originalName?: string,
    // True when the bytes came from an image model. Recorded at creation
    // because nothing downstream can tell afterwards — our renderers strip the
    // C2PA marker the model embeds.
    aiGenerated = false,
    // Bytes stored, for the plan's media storage (0 = not known).
    fileSize = 0
  ) {
    return this._media.model.media.create({
      data: {
        organization: {
          connect: {
            id: org,
          },
        },
        name: fileName,
        path: filePath,
        originalName: originalName || null,
        aiGenerated,
        fileSize: Math.max(0, Math.round(fileSize || 0)),
        // Every caller lands here with a stored path, and storage keeps the
        // extension it validated, so this is the one place that can record the
        // type. Before this the column defaulted to `image` for everything,
        // videos included.
        type: mediaTypeFromPath(filePath),
      },
      select: {
        id: true,
        name: true,
        originalName: true,
        path: true,
        thumbnail: true,
        poster: true,
        alt: true,
        aiGenerated: true,
        type: true,
        credit: true,
      },
    });
  }

  setCredit(org: string, id: string, credit: string) {
    return this._media.model.media.updateMany({
      where: { id, organizationId: org },
      data: { credit },
    });
  }

  // Only over an empty poster: a poster written meanwhile (the run after the
  // upload and the daily one racing) is kept.
  async setPoster(id: string, poster: string) {
    const { count } = await this._media.model.media.updateMany({
      where: { id, poster: null },
      data: { poster },
    });
    return count === 1;
  }

  // Bytes the organisation's library holds now. A file deleted from the
  // library stops counting at once: the customer freed the space, and the
  // stored copy goes in the daily sweep 30 days later.
  //
  // Raw SQL, not `aggregate`: the column is a 32-bit Int, and a sum past
  // 2 GB (every plan allows more) has to come back as a bigint.
  async storageUsed(org: string): Promise<number> {
    const rows = await (
      this._media.model as unknown as Pick<PrismaService, '$queryRaw'>
    ).$queryRaw<{ used: bigint | number | null }[]>`
      SELECT COALESCE(SUM("fileSize"), 0)::bigint AS used
      FROM "Media"
      WHERE "organizationId" = ${org} AND "deletedAt" IS NULL`;
    return Number(rows?.[0]?.used ?? 0);
  }

  // Rows saved before the size was recorded (the column defaulted to 0).
  mediaWithoutSize(take: number, afterId?: string) {
    return this._media.model.media.findMany({
      where: { fileSize: 0, ...(afterId ? { id: { gt: afterId } } : {}) },
      select: { id: true, path: true },
      orderBy: { id: 'asc' },
      take,
    });
  }

  setFileSize(id: string, fileSize: number) {
    return this._media.model.media.update({
      where: { id },
      data: { fileSize },
    });
  }

  // One-off repair for the column that was never written. Rows keep resolving
  // through their path either way (`isVideoMedia`), so this can run before or
  // after the readers ship; what it buys is a column the database itself can
  // filter and page on.
  async backfillMediaType(apply: boolean) {
    const candidates = await this._media.model.media.findMany({
      where: { type: { not: 'video' } },
      select: { id: true, path: true },
    });
    const videos = candidates.filter(
      (row: { path: string }) => mediaTypeFromPath(row.path) === 'video'
    );

    if (apply) {
      // Chunked so the id list stays a sane query even on a large library.
      for (let i = 0; i < videos.length; i += 500) {
        await this._media.model.media.updateMany({
          where: { id: { in: videos.slice(i, i + 500).map((v) => v.id) } },
          data: { type: 'video' },
        });
      }
    }

    return { scanned: candidates.length, videos };
  }

  /**
   * Which of these pictures are in the library only as deleted ones: a
   * deleted row and no live row for the same file. By id or by
   * path, since a post's image list may hold either.
   */
  async deletedFromLibrary(org: string, ids: string[], paths: string[]) {
    if (!ids.length && !paths.length) {
      return [];
    }
    const rows = await this._media.model.media.findMany({
      where: {
        organizationId: org,
        OR: [{ id: { in: ids } }, { path: { in: paths } }],
      },
      select: { id: true, path: true, deletedAt: true },
    });
    const live = new Set(rows.filter((r) => !r.deletedAt).map((r) => r.path));
    return rows.filter((r) => r.deletedAt && !live.has(r.path));
  }

  getMediaById(id: string) {
    return this._media.model.media.findUnique({
      where: {
        id,
      },
    });
  }

  // Deleted media stays out: Studio reopened a deleted clip from its draft.
  getMediaByIdForOrg(org: string, id: string) {
    return this._media.model.media.findFirst({
      where: { id, organizationId: org, deletedAt: null },
      select: { id: true, path: true, canvasJson: true, designSpec: true },
    });
  }

  getMediaByPathForOrg(org: string, path: string) {
    return this._media.model.media.findFirst({
      where: { path, organizationId: org, deletedAt: null },
      select: { id: true, path: true, canvasJson: true, designSpec: true },
    });
  }

  // The same file by its address, the live row before a deleted one: a post
  // the assistant made names its pictures by address, not by library id.
  getMediaByPathOrg(org: string, path: string) {
    return this._media.model.media.findFirst({
      where: { path, organizationId: org },
      orderBy: { deletedAt: { sort: 'desc', nulls: 'first' } },
    });
  }

  // Full row, org-scoped — for post-media resolution where the caller must
  // never reach another org's asset by id.
  getMediaByIdOrg(org: string, id: string) {
    return this._media.model.media.findFirst({
      where: { id, organizationId: org },
    });
  }

  attachRetouch(
    org: string,
    id: string,
    data: { spec: unknown; sourceId: string; level: string }
  ) {
    return this._media.model.media
      .update({
        where: { id, organizationId: org },
        data: {
          retouchSpec: data.spec as Prisma.InputJsonValue,
          retouchSourceId: data.sourceId,
          retouchLevel: data.level,
        },
        select: { id: true },
      })
      .catch(mediaNotFound);
  }

  saveDesignSpec(org: string, id: string, spec: StudioSpec) {
    return this._media.model.media
      .update({
        where: { id, organizationId: org },
        data: { designSpec: spec as unknown as Prisma.InputJsonValue },
        select: { id: true },
      })
      .catch(mediaNotFound);
  }

  // The flat generation shape (headline/subtext/cta over a background). Stored
  // so Studio can rebuild an editable canvas from it (a branded draft the agent
  // produced server-side). Shares the `designSpec` column with `StudioSpec`;
  // the two are told apart on read by shape (`layout`/`headline` vs `layers`).
  savePostDesignSpec(org: string, id: string, spec: PostDesignSpec) {
    return this._media.model.media
      .update({
        where: { id, organizationId: org },
        data: { designSpec: spec as unknown as Prisma.InputJsonValue },
        select: { id: true },
      })
      .catch(mediaNotFound);
  }

  saveCanvasJson(org: string, id: string, canvasJson: string) {
    return this._media.model.media
      .update({
        where: { id, organizationId: org },
        data: { canvasJson },
        select: { id: true },
      })
      .catch(mediaNotFound);
  }

  setTemplateFlag(org: string, id: string, isTemplate: boolean) {
    return this._media.model.media
      .update({
        where: { id, organizationId: org },
        data: { isTemplate },
        select: { id: true, isTemplate: true },
      })
      .catch(mediaNotFound);
  }

  getTemplates(org: string) {
    return this._media.model.media.findMany({
      where: {
        organizationId: org,
        isTemplate: true,
        deletedAt: null,
        canvasJson: { not: null },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, path: true, createdAt: true },
      take: 200,
    });
  }

  // updateMany, not update: update throws on a missing row, so an unknown id
  // or another org's media answered 500. Null when nothing of this org matched.
  async deleteMedia(org: string, id: string) {
    const { count } = await this._media.model.media.updateMany({
      where: { id, organizationId: org, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    return count ? { id } : null;
  }

  async saveMediaInformation(org: string, data: SaveMediaInformationDto) {
    const { count } = await this._media.model.media.updateMany({
      where: { id: data.id, organizationId: org, deletedAt: null },
      data: {
        alt: data.alt,
        thumbnail: data.thumbnail,
        thumbnailTimestamp: data.thumbnailTimestamp,
      },
    });
    if (!count) {
      return null;
    }
    return this._media.model.media.findUnique({
      where: { id: data.id },
      select: {
        id: true,
        name: true,
        originalName: true,
        alt: true,
        thumbnail: true,
        poster: true,
        path: true,
        thumbnailTimestamp: true,
      },
    });
  }

  async getMedia(org: string, page: number, search?: string, type?: MediaType) {
    const pageNum = (page || 1) - 1;
    const trimmedSearch = search?.trim();
    const searchFilter = trimmedSearch
      ? {
          originalName: {
            contains: trimmedSearch,
            mode: 'insensitive' as const,
          },
        }
      : {};
    // The video tab used to filter the 18 rows it had already been given, so a
    // page of images showed nothing while the pager still promised more pages.
    // Rows written before the backfill say `image` for everything, so a video
    // filter has to accept the extension too, and an image filter has to
    // exclude it.
    const typeFilter = !type
      ? {}
      : type === 'video'
      ? {
          OR: [
            { type: 'video' },
            { path: { endsWith: '.mp4', mode: 'insensitive' as const } },
          ],
        }
      : {
          type: { not: 'video' },
          NOT: { path: { endsWith: '.mp4', mode: 'insensitive' as const } },
        };
    const query = {
      where: {
        organization: {
          id: org,
        },
        deletedAt: null as null,
        ...searchFilter,
        ...typeFilter,
      },
    };
    const pages = Math.ceil((await this._media.model.media.count(query)) / 18);
    const results = await this._media.model.media.findMany({
      where: {
        organizationId: org,
        deletedAt: null as null,
        ...searchFilter,
        ...typeFilter,
      },
      orderBy: {
        createdAt: 'desc',
      },
      select: {
        id: true,
        name: true,
        originalName: true,
        path: true,
        thumbnail: true,
        poster: true,
        alt: true,
        thumbnailTimestamp: true,
        aiGenerated: true,
        type: true,
        credit: true,
        createdAt: true,
      },
      skip: pageNum * 18,
      take: 18,
    });

    return {
      pages,
      results,
    };
  }
}
