import { HttpException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import pLimit from 'p-limit';
import sharp from 'sharp';
import { fetch } from 'undici';
import { isOwnMediaUrl } from '@gitroom/helpers/utils/own.media.url';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { BrandKitService } from '@gitroom/nestjs-libraries/database/prisma/brand-kit/brand-kit.service';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { ssrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { recordFeatureEvent } from '@gitroom/nestjs-libraries/feature-events/feature-events.record';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { runFfmpeg, runTool } from '@gitroom/nestjs-libraries/videos/ffmpeg.run';
import { localSource } from '@gitroom/nestjs-libraries/videos/poster/video.poster';
import {
  captionAss,
  checkMontageRequest,
  ClipProbe,
  concatArgs,
  concatList,
  PART_EXTENSION,
  endCardArgs,
  endCardAss,
  endCardLogoBox,
  endCardSeconds,
  cardTextColour,
  MONTAGE_LIMITS,
  MONTAGE_SIZES,
  MontageRequest,
  MontageSegment,
  montageSeconds,
  MontageOutput,
  outputOf,
  planSegments,
  probeArgs,
  readProbe,
  segmentArgs,
} from '@gitroom/nestjs-libraries/videos/montage/montage.plan';

// Puts a video together from clips of the media library, on the server, and
// answers at once: encoding takes longer than an assistant's run or a load
// balancer waits. The finished video goes to the library and the workspace
// is told, the way an AI clip is (MediaService.startVideo).
//
// The box is small and shared with the web servers, so: one video at a time
// per workspace, one ffmpeg at a time per process (ffmpeg.run.ts) at a lower
// priority, every part bounded in time, and the whole job too.

const LOCK_PREFIX = 'video-montage:lock:';
const JOB_PREFIX = 'video-montage:job:';
const DAY_PREFIX = 'video-montage:day:';
const PENDING = 'pending';
const DONE = 'done:';
const FAILED = 'failed:';
// Longer than the job may take, so a process that stopped mid-way frees the
// workspace on its own.
const LOCK_SECONDS = 20 * 60;
const JOB_SECONDS = 30 * 60;
const JOB_DEADLINE_MS = 15 * 60 * 1000;
const PART_TIMEOUT_MS = 3 * 60 * 1000;
const PROBE_TIMEOUT_MS = 30 * 1000;
const LOGO_BYTES = 10 * 1024 * 1024;

export const MONTAGE_BUSY =
  'A video is already being put together for this workspace. Start the next one when it is in the media library.';
export const MONTAGE_FAILED = 'Could not put the video together, please try again.';
const DAILY_LIMIT = `This workspace has put together ${MONTAGE_LIMITS.perDay} videos today, which is the daily limit. Try again tomorrow.`;
export const MONTAGE_READY_SUBJECT = 'Your video is ready';
export const MONTAGE_READY_MESSAGE = 'Your video is ready. It is in your media library.';
export const MONTAGE_FAILED_SUBJECT = 'Your video could not be put together';

type LibraryClip = { id: string; path: string; aiGenerated: boolean };

export type MontageResult =
  | { status: 'pending' }
  | { status: 'done'; media: Awaited<ReturnType<MediaService['getMediaByIdOrg']>> }
  | { status: 'failed'; message: string }
  | { status: 'none' };

@Injectable()
export class VideoMontageService {
  private storage = UploadFactory.createStorage();
  private readonly _logger = new Logger('VideoMontage');

  constructor(
    private _mediaService: MediaService,
    private _brandKitService: BrandKitService,
    private _notificationService: NotificationService
  ) {}

  /**
   * Checks the request against the library and the clips themselves, then
   * starts the video and answers. Everything that can be refused is refused
   * here, in words that say what to change, so nobody waits minutes to learn
   * a clip was too short.
   */
  async start(
    orgId: string,
    request: MontageRequest
  ): Promise<{ status: 'started'; id: string; seconds: number; output: MontageOutput }> {
    checkMontageRequest(request);
    const clips = await this.libraryClips(orgId, request);
    // A full library stops here, before any encoding.
    await this._mediaService.assertStorage(orgId, 0);

    const probes = await this.probe(clips);
    const segments = planSegments(request, probes);
    const output = outputOf(request, probes);

    const kit = request.endCard
      ? await this._brandKitService.getNormalized(orgId)
      : null;
    const cardText = (request.endCard?.text ?? '').trim();
    if (request.endCard && !cardText && !kit?.logoPath) {
      throw new HttpException(
        'An end card needs a logo in the Brand Kit or a line of text.',
        400
      );
    }

    const dayKey = `${DAY_PREFIX}${orgId}:${new Date().toISOString().slice(0, 10)}`;
    if (Number((await ioRedis.get(dayKey)) || 0) >= MONTAGE_LIMITS.perDay) {
      throw new HttpException(DAILY_LIMIT, 429);
    }

    const id = randomUUID();
    if ((await ioRedis.set(this.lockKey(orgId), id, 'EX', LOCK_SECONDS, 'NX')) !== 'OK') {
      throw new HttpException(MONTAGE_BUSY, 409);
    }
    try {
      // Counted under the lock, and the count itself is the check: two
      // requests that both read 19 above cannot both become the 20th.
      const today = await ioRedis.incr(dayKey);
      await ioRedis.expire(dayKey, 2 * 24 * 60 * 60);
      if (today > MONTAGE_LIMITS.perDay) {
        await ioRedis.decr(dayKey);
        throw new HttpException(DAILY_LIMIT, 429);
      }
      await ioRedis.set(this.jobKey(orgId, id), PENDING, 'EX', JOB_SECONDS);
    } catch (err) {
      await this.release(orgId, id);
      throw err;
    }

    const started = Date.now();
    void this.make(orgId, { ...request, output }, clips, segments, kit, started).then(
      (media) => this.made(orgId, id, media.id, started),
      (err) => this.failed(orgId, id, err, started)
    );
    return { status: 'started', id, seconds: montageSeconds(request, segments), output };
  }

  /** Where a video started here stands. Another workspace's id names nothing. */
  async result(orgId: string, id: string): Promise<MontageResult> {
    if (!/^[0-9a-f-]{36}$/.test(id || '')) {
      return { status: 'none' };
    }
    const value = await ioRedis.get(this.jobKey(orgId, id));
    if (!value) {
      return { status: 'none' };
    }
    if (value === PENDING) {
      return { status: 'pending' };
    }
    if (value.startsWith(FAILED)) {
      return { status: 'failed', message: value.slice(FAILED.length) };
    }
    const media = await this._mediaService.getMediaByIdOrg(orgId, value.slice(DONE.length));
    return media && !media.deletedAt ? { status: 'done', media } : { status: 'none' };
  }

  private lockKey(orgId: string) {
    return `${LOCK_PREFIX}${orgId}`;
  }

  private jobKey(orgId: string, id: string) {
    return `${JOB_PREFIX}${orgId}:${id}`;
  }

  /** Frees the workspace, unless a later job holds it by now. */
  private async release(orgId: string, id: string) {
    await ioRedis
      .eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0",
        1,
        this.lockKey(orgId),
        id
      )
      .catch((): undefined => undefined);
  }

  /**
   * Each clip as the library of this workspace holds it. A clip of another
   * workspace, a deleted one and an unknown one read the same: it must not
   * be learnt that the file exists.
   */
  private async libraryClips(orgId: string, request: MontageRequest): Promise<LibraryClip[]> {
    return Promise.all(
      request.clips.map(async (clip, index) => {
        const n = index + 1;
        const media = clip.id
          ? await this._mediaService.getMediaByIdOrg(orgId, clip.id)
          : await this._mediaService.getMediaByPathOrg(orgId, clip.path!);
        if (!media || media.deletedAt) {
          throw new HttpException(
            `Clip ${n} is not in this workspace's media library. Use an id or address from the media library.`,
            404
          );
        }
        if (media.type !== 'video') {
          throw new HttpException(
            `Clip ${n} is a picture, not a video. Photos become a video in the video editor (Photos → video).`,
            400
          );
        }
        if (!isOwnMediaUrl(media.path)) {
          throw new HttpException(`Clip ${n} is not stored in the media library.`, 400);
        }
        return { id: media.id, path: media.path, aiGenerated: !!media.aiGenerated };
      })
    );
  }

  /** Where ffmpeg reads a library file: the upload directory, or its address. */
  private source(path: string) {
    return localSource(path) ?? path;
  }

  /** Length, size and sound of each clip; a clip used twice is asked once. */
  private async probe(clips: LibraryClip[]): Promise<ClipProbe[]> {
    const limit = pLimit(3);
    const asked = new Map<string, Promise<ClipProbe>>();
    return Promise.all(
      clips.map((clip, index) => {
        if (!asked.has(clip.path)) {
          asked.set(
            clip.path,
            limit(async () => {
              try {
                return readProbe(
                  await runTool('ffprobe', probeArgs(this.source(clip.path)), PROBE_TIMEOUT_MS)
                );
              } catch (err) {
                this._logger.warn(`probe of media ${clip.id} failed: ${(err as Error)?.message}`);
                throw new HttpException(`Clip ${index + 1} could not be read as a video.`, 400);
              }
            })
          );
        }
        return asked.get(clip.path)!;
      })
    );
  }

  /** The Brand Kit's logo as a PNG that fits the end card, or null. */
  private async logo(
    logoPath: string | null | undefined,
    output: MontageOutput,
    dir: string
  ): Promise<string | null> {
    if (!logoPath || !isOwnMediaUrl(logoPath)) {
      return null;
    }
    try {
      const local = localSource(logoPath);
      let bytes: Buffer;
      if (local) {
        bytes = await readFile(local);
      } else {
        const res = await fetch(logoPath, {
          signal: AbortSignal.timeout(30_000),
          dispatcher: ssrfSafeDispatcher,
        });
        if (!res.ok || Number(res.headers.get('content-length') || 0) > LOGO_BYTES) {
          return null;
        }
        bytes = Buffer.from(await res.arrayBuffer());
      }
      if (bytes.length > LOGO_BYTES) {
        return null;
      }
      const box = endCardLogoBox(MONTAGE_SIZES[output]);
      const out = join(dir, 'logo.png');
      await sharp(bytes)
        .resize({ width: box.width, height: box.height, fit: 'inside' })
        .png()
        .toFile(out);
      return out;
    } catch (err) {
      this._logger.warn(`end card logo could not be read: ${(err as Error)?.message}`);
      return null;
    }
  }

  private async make(
    orgId: string,
    request: MontageRequest & { output: MontageOutput },
    clips: LibraryClip[],
    segments: MontageSegment[],
    kit: Awaited<ReturnType<BrandKitService['getNormalized']>>,
    started: number
  ) {
    const dir = await mkdtemp(join(tmpdir(), 'montage-'));
    const run = async (args: string[]) => {
      if (Date.now() - started > JOB_DEADLINE_MS) {
        throw new Error('the job ran past its deadline');
      }
      await runFfmpeg(args, PART_TIMEOUT_MS, { background: true });
    };
    try {
      const size = MONTAGE_SIZES[request.output];
      const parts: string[] = [];
      for (const segment of segments) {
        const out = join(dir, `part-${segment.index}.${PART_EXTENSION}`);
        let assPath: string | undefined;
        if (segment.caption) {
          assPath = join(dir, `part-${segment.index}.ass`);
          await writeFile(assPath, captionAss(segment.caption, segment.duration, size), 'utf8');
        }
        await run(
          segmentArgs({
            source: this.source(clips[segment.index].path),
            segment,
            output: request.output,
            fit: request.fit ?? 'cover',
            assPath,
            out,
          })
        );
        parts.push(out);
      }

      if (request.endCard) {
        const seconds = endCardSeconds(request);
        const text = (request.endCard.text ?? '').trim();
        const logoPath = await this.logo(kit?.logoPath, request.output, dir);
        if (!logoPath && !text) {
          throw new HttpException(
            "The Brand Kit's logo could not be read for the end card. Upload it again in the Brand Kit, or give the end card a line of text.",
            400
          );
        }
        let assPath: string | undefined;
        if (text) {
          assPath = join(dir, 'card.ass');
          await writeFile(
            assPath,
            endCardAss(
              text,
              seconds,
              size,
              cardTextColour(kit?.colors.text ?? '#ffffff', kit?.colors.secondary ?? '#0a0e1a'),
              !!logoPath
            ),
            'utf8'
          );
        }
        const out = join(dir, `card.${PART_EXTENSION}`);
        await run(
          endCardArgs({
            seconds,
            output: request.output,
            background: kit?.colors.secondary ?? '#0a0e1a',
            logoPath: logoPath ?? undefined,
            assPath,
            out,
          })
        );
        parts.push(out);
      }

      const listPath = join(dir, 'parts.txt');
      const outPath = join(dir, 'video.mp4');
      await writeFile(listPath, concatList(parts), 'utf8');
      await run(concatArgs(listPath, outPath));

      const buffer = await readFile(outPath);
      await this._mediaService.assertStorage(orgId, buffer.length);
      const name = `video-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.mp4`;
      const stored = await this.storage.uploadFile({
        buffer,
        originalname: name,
        mimetype: 'video/mp4',
        size: buffer.length,
        fieldname: 'file',
      } as unknown as Express.Multer.File);
      // A video made of AI clips is AI-made: TikTok and YouTube ask the post
      // to say so, and the composer reads this flag.
      return await this._mediaService.saveFile(
        orgId,
        stored.originalname,
        stored.path,
        name,
        clips.some((clip) => clip.aiGenerated),
        buffer.length
      );
    } finally {
      await rm(dir, { recursive: true, force: true }).catch((): undefined => undefined);
    }
  }

  private async made(orgId: string, id: string, mediaId: string, started: number) {
    recordFeatureEvent({
      feature: 'studio.video.montage',
      outcome: 'ok',
      durationMs: Date.now() - started,
      client: 'system',
      organizationId: orgId,
    });
    try {
      await ioRedis.set(this.jobKey(orgId, id), `${DONE}${mediaId}`, 'EX', JOB_SECONDS);
      await this.release(orgId, id);
      // The window that asked may be long closed.
      await this._notificationService.inAppNotification(
        orgId,
        MONTAGE_READY_SUBJECT,
        MONTAGE_READY_MESSAGE,
        false,
        false,
        'success',
        'media'
      );
    } catch (err) {
      this._logger.error(
        `video ${id} saved as ${mediaId}, but finishing it failed: ${(err as Error)?.message}`
      );
    }
  }

  private async failed(orgId: string, id: string, err: unknown, started: number) {
    const status = err instanceof HttpException ? err.getStatus() : 500;
    recordFeatureEvent({
      feature: 'studio.video.montage',
      outcome: status >= 500 ? 'failed' : 'rejected',
      code: `HTTP_${status}`,
      durationMs: Date.now() - started,
      client: 'system',
      organizationId: orgId,
    });
    // Our own words reach the customer; anything else stays in the log.
    const message =
      err instanceof HttpException && status < 500 ? err.message : MONTAGE_FAILED;
    this._logger.warn(`video ${id} failed: ${(err as Error)?.message}`);
    try {
      await ioRedis.set(this.jobKey(orgId, id), `${FAILED}${message}`, 'EX', JOB_SECONDS);
      await this.release(orgId, id);
      await this._notificationService.inAppNotification(
        orgId,
        MONTAGE_FAILED_SUBJECT,
        message,
        false,
        false,
        'fail',
        'media'
      );
    } catch (e) {
      this._logger.error(`video ${id}: recording the failure failed: ${(e as Error)?.message}`);
    }
  }
}
