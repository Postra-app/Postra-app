// Sends one file to storage in parts, straight from the browser. Our API
// starts the upload, signs every part for its exact length and puts the parts
// together, so the checks on the file (its real type, its size, the plan's
// storage) stay on the server.

export interface UploadedPart {
  PartNumber: number;
  ETag: string;
}

export interface UploadSteps<Result> {
  start(): Promise<{ uploadId: string; key: string }>;
  sign(part: {
    uploadId: string;
    key: string;
    partNumber: number;
    size: number;
  }): Promise<{ url: string }>;
  put(
    url: string,
    body: Blob,
    onProgress: (sent: number) => void,
    signal: AbortSignal
  ): Promise<string>;
  finish(upload: {
    uploadId: string;
    key: string;
    parts: UploadedPart[];
  }): Promise<Result>;
  abort(upload: { uploadId: string; key: string }): Promise<unknown>;
}

// A refusal that comes back the same however often it is sent.
export class UploadStepError extends Error {
  constructor(
    message: string,
    readonly status = 0
  ) {
    super(message);
  }
}

const MB = 1024 * 1024;
// S3 takes at most 10,000 parts, none but the last under 5 MB.
export const partSize = (fileSize: number) =>
  Math.max(5 * MB, Math.ceil(fileSize / 10_000));

// One 503 from S3 on part 7 of a 192 MB file aborted the whole upload: S3 asks
// callers to slow down for longer than a few seconds.
export const RETRY_DELAYS = [0, 1000, 3000, 5000, 10000, 20000, 30000];

// 0 is no answer at all. 403 from storage is a signature that has expired; the
// part is signed again before every attempt.
const worthRetrying = (err: unknown) =>
  !(err instanceof UploadStepError) ||
  [0, 403, 408, 429].includes(err.status) ||
  err.status >= 500;

const aborted = () => new DOMException('The upload was cancelled', 'AbortError');

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(aborted());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });

const backOnline = (signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      resolve();
      return;
    }
    const done = () => {
      window.removeEventListener('online', done);
      signal.removeEventListener('abort', done);
      if (signal.aborted) {
        reject(aborted());
      } else {
        resolve();
      }
    };
    window.addEventListener('online', done);
    signal.addEventListener('abort', done);
  });

export type Slot = <T>(job: () => Promise<T>) => Promise<T>;

// At most `limit` jobs at a time; the rest wait their turn.
export const slots = (limit: number): Slot => {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (job) => {
    if (running >= limit) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      running++;
    }
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) {
        next();
      } else {
        running--;
      }
    }
  };
};

export async function uploadInParts<Result>(
  data: Blob,
  steps: UploadSteps<Result>,
  options: {
    signal: AbortSignal;
    onProgress: (sent: number) => void;
    slot: Slot;
    retryDelays?: number[];
  }
): Promise<Result> {
  const { onProgress, slot, retryDelays = RETRY_DELAYS } = options;
  // One part given up on stops the others too.
  const stop = new AbortController();
  const cancel = () => stop.abort();
  if (options.signal.aborted) {
    throw aborted();
  }
  options.signal.addEventListener('abort', cancel, { once: true });

  let upload: { uploadId: string; key: string } | undefined;
  try {
    upload = await steps.start();
    if (stop.signal.aborted) {
      throw aborted();
    }
    const { uploadId, key } = upload;
    const size = partSize(data.size);
    const sent: number[] = [];
    const report = (index: number, bytes: number) => {
      sent[index] = bytes;
      onProgress(sent.reduce((sum, n) => sum + (n || 0), 0));
    };

    const sendPart = async (index: number): Promise<UploadedPart> => {
      const body = data.slice(index * size, (index + 1) * size);
      for (let attempt = 0; ; attempt++) {
        if (stop.signal.aborted) {
          throw aborted();
        }
        try {
          const { url } = await steps.sign({
            uploadId,
            key,
            partNumber: index + 1,
            size: body.size,
          });
          // Cancelled while the part was being signed.
          if (stop.signal.aborted) {
            throw aborted();
          }
          const ETag = await steps.put(
            url,
            body,
            (bytes) => report(index, bytes),
            stop.signal
          );
          report(index, body.size);
          return { PartNumber: index + 1, ETag };
        } catch (err) {
          if (
            stop.signal.aborted ||
            attempt >= retryDelays.length ||
            !worthRetrying(err)
          ) {
            throw err;
          }
          report(index, 0);
          await backOnline(stop.signal);
          await pause(retryDelays[attempt], stop.signal);
        }
      }
    };

    const count = Math.max(1, Math.ceil(data.size / size));
    const parts = await Promise.all(
      Array.from({ length: count }, (_, index) =>
        slot(() => sendPart(index)).catch((err) => {
          stop.abort();
          throw err;
        })
      )
    );
    if (stop.signal.aborted) {
      throw aborted();
    }
    // Not sent twice: when the answer is lost, the file may be saved already.
    return await steps.finish({ uploadId, key, parts });
  } catch (err) {
    if (upload) {
      // Parts of an upload never finished stay in storage, and are paid for.
      await steps.abort(upload).catch((): undefined => undefined);
    }
    throw options.signal.aborted ? aborted() : err;
  } finally {
    options.signal.removeEventListener('abort', cancel);
  }
}
