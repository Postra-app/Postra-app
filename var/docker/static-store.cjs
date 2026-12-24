// The scripts, styles and fonts of this build (/_next/static) go to the
// bucket shared by every build, before the apps start.
//
// A release replaces the servers while people have the app open, and a tab
// loaded from this build will ask the next build's servers for these files.
// Next.js serves only the files of its own build; nginx then asks the
// backend, which reads them from the bucket (var/docker/nginx.conf,
// libraries/nestjs-libraries/src/static-store/static.store.ts).
//
// Without APP_STATIC_BUCKET nothing is written. A failed write never stops
// the container: the app starting matters more than a tab of an old build.

const { readdir, readFile } = require('node:fs/promises');
const path = require('node:path');

const STATIC_DIR = path.join(__dirname, '..', '..', 'apps', 'frontend', '.next', 'static');
// The names carry a hash of the content, so a file never changes under its
// name; the header is the one Next.js sends for the same address.
const CACHE_CONTROL = 'public, max-age=31536000, immutable';
// The whole write, on a server next to the bucket, takes seconds.
const TIMEOUT_MS = 120000;

const listFiles = async (dir) => {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort();
};

const s3Put = (bucket, region) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
  // On a server the role of the machine signs the request.
  const client = new S3Client({ region });
  return (key, body) =>
    client.send(
      new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, CacheControl: CACHE_CONTROL })
    );
};

async function pushStatic({
  dir = STATIC_DIR,
  bucket = process.env.APP_STATIC_BUCKET,
  region = process.env.APP_STATIC_REGION,
  put,
  concurrency = 16,
  log = console.log,
} = {}) {
  if (!bucket) {
    log('[static-store] no bucket set, nothing written');
    return { written: 0, failed: 0 };
  }
  const files = await listFiles(dir);
  const send = put || s3Put(bucket, region);
  let written = 0;
  let failed = 0;
  let firstError;
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const key = files[next++];
      try {
        await send(key, await readFile(path.join(dir, key)));
        written++;
      } catch (error) {
        failed++;
        firstError ??= error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  if (failed) {
    log(
      `[static-store] FAILED: ${failed} of ${files.length} files not written (${firstError?.name || 'error'})`
    );
  } else {
    log(`[static-store] ${written} files written`);
  }
  return { written, failed };
}

module.exports = { pushStatic, listFiles, CACHE_CONTROL };

if (require.main === module) {
  const timer = setTimeout(() => {
    console.log('[static-store] FAILED: still writing after 120 s, starting the apps');
    process.exit(0);
  }, TIMEOUT_MS);
  pushStatic()
    .catch((error) => console.log(`[static-store] FAILED: ${error?.name || 'error'}`))
    .finally(() => {
      clearTimeout(timer);
      process.exit(0);
    });
}
