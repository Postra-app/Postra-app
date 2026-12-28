import XHRUpload from '@uppy/xhr-upload';
import Transloadit from '@uppy/transloadit';
import { MultipartUploader } from '@gitroom/react/helpers/uppy.multipart';
import { UploadStepError } from '@gitroom/react/helpers/upload.in.parts';

const fetchUploadApiEndpoint = async (
  fetch: any,
  endpoint: string,
  data: any
) => {
  const res = await fetch(`/media/${endpoint}`, {
    method: 'POST',
    body: JSON.stringify(data),
    headers: {
      accept: 'application/json',
      'Content-Type': 'application/json',
    },
  });
  // Our fetch does not throw on HTTP errors, and Uppy takes whatever this
  // returns as a finished step: an error body became an uploaded file.
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    let message = body;
    try {
      message = JSON.parse(body)?.message || body;
    } catch {
      // not JSON: keep the text
    }
    throw new UploadStepError(
      message || `${endpoint} failed (${res.status})`,
      res.status
    );
  }
  return res.json();
};

// Define the factory to return appropriate Uppy configuration
export const getUppyUploadPlugin = (
  provider: string,
  fetch: any,
  backendUrl: string,
  transloadit: string[] = []
) => {
  switch (provider) {
    case 'transloadit':
      return {
        plugin: Transloadit,
        options: {
          waitForEncoding: true,
          alwaysRunAssembly: true,
          assemblyOptions: {
            params: {
              auth: { key: transloadit[0] },
              template_id: transloadit[1],
            },
          },
        },
      };
    case 'cloudflare':
    // s3 shares the same chunked, direct-to-bucket multipart path (presigned
    // part URLs) — see s3.uploader.ts on the backend. This bypasses nginx's
    // body-size cap and avoids buffering the whole file in backend memory.
    case 's3':
      return {
        plugin: MultipartUploader,
        options: {
          request: (endpoint: string, data: unknown) =>
            fetchUploadApiEndpoint(fetch, endpoint, data),
        },
      };
    case 'local':
      return {
        plugin: XHRUpload,
        options: {
          endpoint: `${backendUrl}/media/upload-server`,
          withCredentials: true,
        },
      };

    default:
      throw new Error(`Unsupported storage provider: ${provider}`);
  }
};
