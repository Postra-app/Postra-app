import { BasePlugin, type Uppy, type UppyFile } from '@uppy/core';
import {
  slots,
  uploadInParts,
  UploadStepError,
  UploadSteps,
} from '@gitroom/react/helpers/upload.in.parts';

// Uppy's own S3 plugin (from version 6) puts the parts together in the browser,
// so the server would no longer see a file before it is stored. This one keeps
// our endpoints for every step. https://uppy.io/docs/guides/building-plugins/

type Body = Record<string, unknown>;
type File = UppyFile<any, Body>;

export interface MultipartOptions {
  id?: string;
  request: (endpoint: string, data: unknown) => Promise<any>;
}

// XMLHttpRequest, because fetch does not report how much has been sent.
export const putPart: UploadSteps<unknown>['put'] = (
  url,
  body,
  onProgress,
  signal
) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const cancel = () => xhr.abort();
    signal.addEventListener('abort', cancel, { once: true });
    xhr.open('PUT', url);
    // Without a limit a connection that dies silently holds the upload for ever.
    xhr.timeout = 10 * 60 * 1000;
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onloadend = () => {
      signal.removeEventListener('abort', cancel);
      const etag = xhr.getResponseHeader('ETag');
      if (xhr.status >= 200 && xhr.status < 300 && etag) {
        resolve(etag);
        return;
      }
      reject(
        new UploadStepError(
          `The storage answered ${xhr.status || 'nothing'}`,
          xhr.status
        )
      );
    };
    xhr.send(body);
  });

export class MultipartUploader extends BasePlugin<
  MultipartOptions,
  any,
  Body
> {
  // Browsers open six connections to one host over HTTP/1.1.
  private slot = slots(6);

  constructor(uppy: Uppy<any, Body>, opts: MultipartOptions) {
    super(uppy, opts);
    this.type = 'uploader';
    this.id = opts.id || 'MultipartUploader';
  }

  override install() {
    this.uppy.addUploader(this.upload);
  }

  override uninstall() {
    this.uppy.removeUploader(this.upload);
  }

  private upload = async (ids: string[]) => {
    const files = ids
      .map((id) => this.uppy.getFile(id))
      .filter((file): file is File => !!file && !file.error);
    if (!files.length) {
      return;
    }
    this.uppy.emit('upload-start', files);
    await Promise.allSettled(files.map((file) => this.send(file)));
  };

  private async send(file: File) {
    const { request } = this.opts;
    const data = file.data as Blob;
    const described = { name: file.name, size: data.size, type: file.type };
    const cancelled = new AbortController();
    const removed = (gone: File) => {
      if (gone.id === file.id) cancelled.abort();
    };
    const all = () => cancelled.abort();
    this.uppy.on('file-removed', removed);
    this.uppy.on('cancel-all', all);
    const started = Date.now();
    try {
      const body = await uploadInParts<Body>(
        data,
        {
          start: () =>
            request('create-multipart-upload', {
              file: described,
              contentType: file.type,
              fileHash: '',
            }),
          sign: (part) => request('sign-part', part),
          put: putPart,
          finish: (upload) =>
            request('complete-multipart-upload', { file: described, ...upload }),
          abort: (upload) => request('abort-multipart-upload', upload),
        },
        {
          signal: cancelled.signal,
          slot: this.slot,
          onProgress: (bytesUploaded) => {
            const current = this.uppy.getFile(file.id);
            if (current) {
              this.uppy.emit('upload-progress', current, {
                uploadStarted: current.progress.uploadStarted ?? started,
                bytesUploaded,
                bytesTotal: data.size,
              });
            }
          },
        }
      );
      const current = this.uppy.getFile(file.id);
      if (current) {
        this.uppy.emit('upload-success', current, {
          status: 200,
          body,
          uploadURL: body.Location as string,
        });
      }
    } catch (err) {
      // Cancelled or removed by the customer: there is nobody to tell.
      if (cancelled.signal.aborted) return;
      this.uppy.emit(
        'upload-error',
        this.uppy.getFile(file.id),
        err instanceof Error ? err : new Error(String(err))
      );
      throw err;
    } finally {
      this.uppy.off('file-removed', removed);
      this.uppy.off('cancel-all', all);
    }
  }
}
