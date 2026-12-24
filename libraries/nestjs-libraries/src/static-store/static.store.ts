import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Logger } from '@nestjs/common';
import type { Readable } from 'stream';

// Scripts, styles and fonts (/_next/static) of every build that has run, in
// one bucket.
//
// A release replaces the servers while people have the app open. A tab loaded
// from the earlier build asks the new server for that build's scripts, and
// Next.js serves only the files of its own build, so the request answered 404
// and the screen fell over. Next.js, "Version Skew": static files can be
// shared across deployments; keeping them all in one place removes the skew.
//
// Every server writes its build's files to the bucket when it starts
// (var/docker/static-store.cjs). When Next.js has no such file, nginx asks
// the backend (static-store.controller.ts), which reads it from the bucket.
// Without a bucket (a laptop, the test stack) every file is missing, as
// before.

const PREFIX = '_next/static/';
const MAX_PATH = 512;
const SEGMENT = /^[A-Za-z0-9._~()[\]@-]+$/;

// How long a missing file is remembered. A scan for made-up names costs one
// read of the bucket a name, not one a request.
const MISS_TTL_MS = 30_000;
const MISS_LIMIT = 2000;

/**
 * The key in the bucket for a request path under /static-store/, or null
 * when the path is not a static file of a build.
 */
export const staticStoreKey = (path: string): string | null => {
  if (!path || path.length > MAX_PATH) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (!decoded.startsWith(PREFIX)) return null;
  const key = decoded.slice(PREFIX.length);
  const segments = key.split('/');
  const safe = segments.every(
    (s) => SEGMENT.test(s) && s !== '.' && s !== '..'
  );
  return safe ? key : null;
};

const TYPES: Record<string, string> = {
  js: 'application/javascript; charset=UTF-8',
  mjs: 'application/javascript; charset=UTF-8',
  css: 'text/css; charset=UTF-8',
  map: 'application/json; charset=UTF-8',
  json: 'application/json; charset=UTF-8',
  txt: 'text/plain; charset=UTF-8',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  mp4: 'video/mp4',
  webm: 'video/webm',
  wasm: 'application/wasm',
};

/** What the browser is told the file is; the name decides, not the bucket. */
export const staticContentType = (key: string) =>
  TYPES[key.slice(key.lastIndexOf('.') + 1).toLowerCase()] ||
  'application/octet-stream';

export type StoredStaticFile = { body: Readable; length?: number };

type Client = Pick<S3Client, 'send'>;

const isMissing = (error: unknown) => {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404;
};

export class StaticStore {
  private _logger = new Logger(StaticStore.name);
  private _client?: Client;
  private _missing = new Map<string, number>();

  constructor(
    private _bucket = process.env.APP_STATIC_BUCKET,
    private _region = process.env.APP_STATIC_REGION,
    client?: Client,
    private _now: () => number = Date.now
  ) {
    this._client = client;
  }

  private client() {
    // On a server the role of the machine signs the request (the default
    // credential chain), as for uploads.
    this._client ??= new S3Client({ region: this._region });
    return this._client;
  }

  private remember(key: string) {
    if (this._missing.size >= MISS_LIMIT) this._missing.clear();
    this._missing.set(key, this._now() + MISS_TTL_MS);
  }

  /** The file, or null when no build has written it (or there is no bucket). */
  async read(key: string): Promise<StoredStaticFile | null> {
    if (!this._bucket) return null;
    const until = this._missing.get(key);
    if (until !== undefined) {
      if (until > this._now()) return null;
      this._missing.delete(key);
    }
    try {
      const found = await this.client().send(
        new GetObjectCommand({ Bucket: this._bucket, Key: key })
      );
      if (!found.Body) return null;
      return { body: found.Body as Readable, length: found.ContentLength };
    } catch (error) {
      if (isMissing(error)) {
        this.remember(key);
        return null;
      }
      // The bucket did not answer: the file is as good as missing for this
      // request, and the next one asks again.
      this._logger.warn(
        `static store: ${(error as Error)?.name || 'error'} reading a file`
      );
      return null;
    }
  }
}
