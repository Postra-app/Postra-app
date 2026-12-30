import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Uppy, { BasePlugin, UploadResult, UppyFile } from '@uppy/core';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { getUppyUploadPlugin } from '@gitroom/react/helpers/uppy.upload';

// Uppy styles
import { useVariables } from '@gitroom/react/helpers/variable.context';
import Compressor from '@uppy/compressor';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { mp4HasMoov } from '@gitroom/helpers/utils/mp4.complete';
import { useLaunchStore } from '@gitroom/frontend/components/new-launch/store';
import { uniqBy } from 'lodash';
import { describeAllowed } from '@gitroom/frontend/components/media/describe-allowed';
import { codeOfError, reportFeature } from '@gitroom/react/helpers/report.feature';
import {
  asMp4Name,
  expandTypes,
  isQuickTime,
  UploadRefused,
} from '@gitroom/frontend/components/media/accepted-types';

// Shrunk to at most 2048 px in the browser before upload (see the size
// check). 1000 px was below Instagram's 1080 and soft everywhere, so 2048.
const MAX_IMAGE_EDGE = 2048;
const COMPRESSED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

// An iPhone video is rewritten as an MP4 in memory, so it has a lower limit
// than a file that is sent as it is (the same limit as the Studio's editor).
const MAX_QUICKTIME_MB = 200;

export class CompressionWrapper<M = any, B = any> extends Compressor<any, any> {
  override async prepareUpload(fileIDs: string[]) {
    const { files } = this.uppy.getState();

    // 1) Only images, and not GIFs. The compressor announces "Compressing
    //    images…" for every file it is handed, videos included.
    const filteredIDs = fileIDs.filter((id) => {
      const f = files[id];
      if (!f) return false;

      const type = f.type ?? '';
      const name = (f.name ?? '').toLowerCase();
      const isGif = type === 'image/gif' || name.endsWith('.gif');

      return type.startsWith('image/') && !isGif;
    });

    // 2) Let @uppy/compressor do its work (convert/resize/etc)
    return super.prepareUpload(filteredIDs);
  }
}

// Shown over the upload progress bar while a file is uploading: a big video
// picked by mistake could not be stopped.
export const UploadCancelButton = ({ uppy }: { uppy: Uppy<any, any> }) => {
  const t = useT();
  const [uploading, setUploading] = useState(false);
  useEffect(() => {
    const update = () =>
      setUploading(Object.keys(uppy.getState().currentUploads ?? {}).length > 0);
    uppy.on('state-update', update);
    update();
    return () => {
      uppy.off('state-update', update);
    };
  }, [uppy]);
  if (!uploading) {
    return null;
  }
  return (
    <button
      type="button"
      onClick={() => uppy.cancelAll()}
      className="pointer-events-auto absolute inset-e-[8px] top-[9px] z-2 h-[28px] px-[12px] rounded-[6px] text-[13px] text-white bg-[rgba(10,14,26,0.9)] border border-white/20 hover:bg-white/10"
    >
      {t('cancel_upload', 'Cancel upload')}
    </button>
  );
};


export function useUppyUploader(props: {
  // @ts-expect-error UploadResult is generic; Uppy's types require its 2 type args
  onUploadSuccess: (result: UploadResult) => void;
  onStart: () => void;
  onEnd: () => void;
  allowedFileTypes: string;
}) {
  const setLocked = useLaunchStore((state) => state.setLocked);
  const toast = useToaster();
  const { storageProvider, backendUrl, disableImageCompression, transloadit } =
    useVariables();
  const { onUploadSuccess, allowedFileTypes } = props;
  const fetch = useFetch();
  return useMemo(() => {
    // Track file order to maintain original sequence after upload
    let fileOrderIndex = 0;

    const uppy2 = new Uppy<any, any>({
      autoProceed: true,
      // No maxFileSize here: Uppy reported its own limit in MiB ("exceeds
      // maximum allowed size of 954 MB"), a number that appears nowhere else,
      // before our 1 GB message could show. The size checks below are the only
      // ones.
      locale: {
        strings: {
          // The stock string ended in a dangling "?" when S3 gave no reason.
          failedToUpload: 'Could not upload %{file}',
        },
      } as any,
    });

    // A file our own checks refuse is explained here and recorded with its
    // reason; the 'error' handler leaves an UploadRefused alone.
    const refuse = (fileId: string, refusal: UploadRefused, message: string) => {
      uppy2.log(refusal.message, 'error');
      reportFeature('media.upload.browser', 'rejected', {
        code: codeOfError(refusal),
      });
      toast.show(message, 'warning');
      uppy2.removeFile(fileId);
    };

    // An iPhone records .mov, the server takes MP4 only: a video picked on the
    // phone was refused. The same pictures and sound go into an MP4 here, with
    // no re-encoding, before any other check sees the file.
    uppy2.addPreProcessor(async (fileIDs) => {
      let lastRefusal: UploadRefused | undefined;
      for (const id of fileIDs) {
        const file = uppy2.getFile(id);
        if (transloadit.length || !file || !isQuickTime(file, allowedFileTypes)) {
          continue;
        }
        if ((file.size || 0) > MAX_QUICKTIME_MB * 1024 * 1024) {
          lastRefusal = new UploadRefused(
            'QUICKTIME_TOO_LARGE',
            `QuickTime file "${file.name}" is over ${MAX_QUICKTIME_MB} MB.`
          );
          refuse(
            id,
            lastRefusal,
            `${file.name} is too large. iPhone videos (.MOV) can be up to ${MAX_QUICKTIME_MB} MB. Save it as an MP4 to upload up to 1 GB.`
          );
          continue;
        }
        try {
          const { ensureMp4 } = await import(
            '@gitroom/frontend/components/video-studio/mp4-source'
          );
          const data = await ensureMp4(file.data as Blob);
          // Cancelled while it was being converted.
          if (!uppy2.getFile(id)) continue;
          const name = asMp4Name(file.name || 'video');
          uppy2.setFileState(id, {
            data,
            size: data.size,
            type: 'video/mp4',
            extension: 'mp4',
            name,
            meta: { ...uppy2.getFile(id).meta, name, type: 'video/mp4' },
          });
        } catch (err) {
          if (!uppy2.getFile(id)) continue;
          console.warn('[Postra:upload] QuickTime to MP4 failed', err);
          lastRefusal = new UploadRefused(
            `QUICKTIME_NOT_CONVERTED:${codeOfError(err)}`,
            `QuickTime file "${file.name}" could not be turned into an MP4.`
          );
          refuse(
            id,
            lastRefusal,
            `${file.name} could not be converted to MP4. Save it as an MP4 (H.264) and try again.`
          );
        }
      }
      if (lastRefusal && !fileIDs.some((id) => uppy2.getFile(id))) {
        throw lastRefusal;
      }
    });

    // check for valid file types it can be something like this image/*,video/mp4.
    // If it's an image, I need to replace image/* with image/png, image/jpeg, image/jpeg, image/gif (separately)
    uppy2.addPreProcessor((fileIDs) => {
      return new Promise<void>((resolve, reject) => {
        const files = uppy2.getFiles();
        const expandedTypes = expandTypes(
          allowedFileTypes,
          transloadit.length > 0
        );

        // A refused file is dropped and named; the rest of the batch goes
        // on. One HEIC next to two JPEGs used to cancel all three, and the
        // toast named only the HEIC.
        let refused = 0;
        let lastError: Error | undefined;
        for (const file of files) {
          if (fileIDs.includes(file.id)) {
            const fileType = file.type;

            // Check if file type is allowed
            const isAllowed = expandedTypes.some((allowedType) => {
              if (allowedType.endsWith('/*')) {
                const baseType = allowedType.replace('/*', '/');
                return fileType?.startsWith(baseType);
              }
              return fileType === allowedType;
            });

            if (!isAllowed) {
              const error = new UploadRefused(
                `TYPE_NOT_ALLOWED:${fileType || 'none'}`,
                `File type "${fileType}" is not allowed for file "${file.name}". Allowed types: ${allowedFileTypes}`
              );
              refuse(
                file.id,
                error,
                `${file.name} can't be uploaded here. ${describeAllowed(
                  allowedFileTypes
                )}`
              );
              refused++;
              lastError = error;
            }
          }
        }

        return refused && refused === fileIDs.length
          ? reject(lastError)
          : resolve();
      });
    });

    uppy2.addPreProcessor((fileIDs) => {
      return new Promise<void>((resolve, reject) => {
        const files = uppy2.getFiles();
        let refused = 0;
        let lastError: Error | undefined;

        for (const file of files) {
          if (fileIDs.includes(file.id)) {
            const isImage = file.type?.startsWith('image/');
            const isVideo = file.type?.startsWith('video/');

            // JPEG, PNG and WebP are shrunk to 2048 px below before upload,
            // so 30 MB is fine for them. Anything sent as it is (a GIF, or
            // every image when compression is off) meets the server's 10 MB
            // limit, and above it came back as a 400 after the whole upload.
            const shrunk =
              !disableImageCompression &&
              COMPRESSED_TYPES.includes(file.type || '');
            const maxImageSize = (shrunk ? 30 : 10) * 1024 * 1024;
            const maxVideoSize = 1000 * 1024 * 1024; // 1GB

            if (isImage && file.size > maxImageSize) {
              const error = new UploadRefused(
                'IMAGE_TOO_LARGE',
                `Image file "${file.name}" is too large. Maximum size allowed is ${
                  shrunk ? 30 : 10
                }MB.`
              );
              refuse(
                file.id,
                error,
                shrunk
                  ? `${file.name} is too large. Images can be up to 30 MB.`
                  : file.type === 'image/gif'
                  ? `${file.name} is too large. GIFs can be up to 10 MB.`
                  : `${file.name} is too large. Images can be up to 10 MB.`
              );
              refused++;
              lastError = error;
              continue;
            }

            if (isVideo && file.size > maxVideoSize) {
              const error = new UploadRefused(
                'VIDEO_TOO_LARGE',
                `Video file "${file.name}" is too large. Maximum size allowed is 1GB.`
              );
              refuse(
                file.id,
                error,
                `${file.name} is too large. Videos can be up to 1 GB.`
              );
              refused++;
              lastError = error;
            }
          }
        }

        // Earlier refusals (the type check) are already out of fileIDs'
        // files; only a batch with nothing left fails as a whole.
        const left = fileIDs.filter((id) => uppy2.getFile(id)).length;
        return refused && !left ? reject(lastError) : resolve();
      });
    });

    // A film saved before its export finished has no index: nothing plays
    // it and no platform takes it. Sixteen bytes a box are read here, so the
    // customer hears it before the upload, not when the post fails. The
    // server checks again (upstream PR #1860).
    uppy2.addPreProcessor(async (fileIDs) => {
      let lastRefusal: UploadRefused | undefined;
      for (const id of fileIDs) {
        const file = uppy2.getFile(id);
        if (transloadit.length || !file || file.type !== 'video/mp4') {
          continue;
        }
        const data = file.data as Blob;
        const whole = await mp4HasMoov(
          async (start, length) =>
            new Uint8Array(await data.slice(start, start + length).arrayBuffer()),
          data.size
        ).catch(() => true);
        if (whole || !uppy2.getFile(id)) continue;
        lastRefusal = new UploadRefused(
          'VIDEO_INCOMPLETE',
          `Video file "${file.name}" has no moov box.`
        );
        refuse(
          id,
          lastRefusal,
          `${file.name} is not a complete video, so it cannot be played or posted. Export or save it again, then upload the new file.`
        );
      }
      if (lastRefusal && !fileIDs.some((id) => uppy2.getFile(id))) {
        throw lastRefusal;
      }
    });

    const { plugin, options } = getUppyUploadPlugin(
      transloadit.length > 0 ? 'transloadit' : storageProvider,
      fetch,
      backendUrl,
      transloadit
    );

    uppy2.use(plugin, options);
    if (!disableImageCompression) {
      uppy2.use(CompressionWrapper, {
        convertTypes: COMPRESSED_TYPES,
        maxWidth: MAX_IMAGE_EDGE,
        maxHeight: MAX_IMAGE_EDGE,
        quality: 1,
      });
    }
    // Set additional metadata when a file is added
    uppy2.on('file-added', (file) => {
      setLocked(true);
      uppy2.setFileMeta(file.id, {
        useCloudflare: storageProvider === 'cloudflare' ? 'true' : 'false', // Example of adding a custom field
        addedOrder: fileOrderIndex++, // Track original order for sorting after upload
        // Add more fields as needed
      });
    });
    uppy2.on('error', (result) => {
      const refused = (result as unknown) instanceof UploadRefused;
      if (!refused) {
        reportFeature('media.upload.browser', 'failed', {
          code: codeOfError(result),
        });
      }
      // One file of a batch failed: the rest are still uploading, and
      // 'complete' reports this one with them. Resetting here dropped every
      // other file of the batch (upstream 29478ed6).
      if (Object.keys(uppy2.getState().currentUploads).length) {
        console.warn('[Postra:upload] a file failed', result);
        return;
      }
      console.error('[Postra:upload] upload failed', result);
      if (!refused) {
        toast.show(
          'Upload failed - please try again.',
          'warning',
          'upload.failed'
        );
      }
      // clear() throws while an upload is registered and leaves the uploader
      // plugin running; cancelAll() removes the files and aborts them
      // (upstream 66d9ef75).
      uppy2.cancelAll();
      setLocked(false);
      props.onEnd();
      fileOrderIndex = 0;
    });
    uppy2.on('upload-start', () => {
      props.onStart();
    });
    // Cancel upload: cancelAll() aborts the requests (and an S3
    // multipart upload through abortMultipartUpload) but fires no 'complete',
    // so the composer would stay locked.
    uppy2.on('cancel-all', () => {
      setLocked(false);
      props.onEnd();
      fileOrderIndex = 0;
    });
    // Files dropped or pasted while others upload start a batch of their
    // own, and each batch ends with its own 'complete' (Uppy takes a batch out
    // of currentUploads before it). The composer stays locked, and the
    // library busy, until the last batch has been uploaded and saved: the
    // first to finish unlocked it while another was still on its way, and a
    // post saved then went out without that file.
    let finishing = 0;
    const settle = () => {
      if (finishing > 0 || Object.keys(uppy2.getState().currentUploads).length) {
        return;
      }
      setLocked(false);
      props.onEnd();
      fileOrderIndex = 0;
    };
    uppy2.on('complete', async (result) => {
      finishing++;
      const failed = result.failed || [];
      if (result.successful?.length) {
        reportFeature('media.upload.browser', 'ok');
      }
      if (failed.length) {
        reportFeature('media.upload.browser', 'failed', {
          code: 'PARTIAL_BATCH',
        });
      }
      // Failed files go too, or the next upload would quietly retry them.
      for (const file of [...result.successful, ...failed]) {
        uppy2.removeFile(file.id);
      }
      if (failed.length) {
        const names = failed.map((f) => f.name).filter(Boolean);
        toast.show(
          `Some files failed to upload${
            names.length ? ` (${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''})` : ''
          } - please try again.`,
          'warning',
          'upload.some_failed'
        );
      }

      // Sort results by original add order to maintain file sequence
      const sortedSuccessful = [...result.successful].sort((a, b) => {
        const orderA = +((a.meta as any)?.addedOrder ?? 0);
        const orderB = +((b.meta as any)?.addedOrder ?? 0);
        return orderA - orderB;
      });

      // whatever happens below, never leave the composer locked
      try {
        if (!result.successful.length) {
          return;
        }
        if (storageProvider === 'local') {
          onUploadSuccess(sortedSuccessful.map((p) => p.response.body));
          return;
        }

        if (transloadit.length > 0) {
          // @ts-expect-error transloadit result is typed as {}; indexing it isn't allowed
          const allRes = result.transloadit?.[0]?.results;
          if (!allRes) {
            throw new Error('empty transloadit assembly result');
          }
          const toSave = uniqBy<{
            name: string;
            originalName: string;
            order: number;
          }>(
            // @ts-expect-error flatMap value is unknown; the callback takes any[]
            Object.values(allRes).flatMap((p: any[]) => {
              return p.flatMap((item) => ({
                name: item.url.split('/').pop(),
                originalName: item.name || '',
                order: +item.user_meta.addedOrder,
              }));
            }),
            (item) => item.name
          );

          const loadAllMedia = (
            await Promise.all(
              toSave.map(async ({ name, originalName, order }) => {
                const saveResponse = await fetch('/media/save-media', {
                  method: 'POST',
                  body: JSON.stringify({
                    name,
                    originalName,
                  }),
                });
                if (!saveResponse.ok) {
                  throw new Error(`save-media failed (${saveResponse.status})`);
                }
                return {
                  file: await saveResponse.json(),
                  order,
                };
              })
            )
          )
            .sort((a, b) => {
              return a.order - b.order;
            })
            .map((p) => p.file);

          onUploadSuccess(loadAllMedia);
          return;
        }

        onUploadSuccess(sortedSuccessful.map((p) => p.response.body.saved));
      } catch (e) {
        console.error('[Postra:upload] post-upload processing failed', e);
        toast.show(
          'Upload failed while saving the file - please try again.',
          'warning',
          'upload.not_saved'
        );
      } finally {
        finishing--;
        settle();
      }
    });
    uppy2.on('upload-success', (file, response) => {
      // Already removed (a refused or cancelled file): nothing to update, and
      // reading its progress threw (upstream c2d35f94).
      const current = uppy2.getState().files[file.id];
      if (!current) {
        return;
      }
      uppy2.setFileState(file.id, {
        progress: current.progress,
        uploadURL: response.body.Location,
        response: response,
        isPaused: false,
      });
    });
    return uppy2;
  }, []);
}
