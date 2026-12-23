import {
  BadRequestException,
  Injectable,
  PipeTransform,
} from '@nestjs/common';
import { fromBuffer } from '@gitroom/nestjs-libraries/upload/file.type';
import {
  UNSUPPORTED_FILE_TYPE,
  UPLOAD_MIME_TYPES,
  toPostableImage,
} from '@gitroom/nestjs-libraries/upload/postable.image';
import {
  INCOMPLETE_MP4,
  isCompleteMp4,
} from '@gitroom/helpers/utils/mp4.complete';

// AVIF and TIFF are accepted and turned into JPEG or PNG (postable.image.ts).
const ALLOWED_MIME_TYPES = UPLOAD_MIME_TYPES;

@Injectable()
export class CustomFileValidationPipe implements PipeTransform {
  async transform(value: any) {
    if (!value || typeof value !== 'object') {
      return value;
    }

    // Skip non-file parameters (org, body, query, etc.)
    if (!('buffer' in value) && !('mimetype' in value) && !('fieldname' in value)) {
      return value;
    }

    if (!value.buffer || !Buffer.isBuffer(value.buffer)) {
      throw new BadRequestException('Invalid file upload.');
    }

    const detected = await fromBuffer(value.buffer);
    if (!detected || !ALLOWED_MIME_TYPES.has(detected.mime)) {
      throw new BadRequestException(UNSUPPORTED_FILE_TYPE);
    }

    const maxSize = this.getMaxSize(detected.mime);
    if (value.size > maxSize) {
      throw new BadRequestException(
        `File size exceeds the maximum allowed size of ${maxSize} bytes.`
      );
    }

    // A film taken before its export finished passes the check of its first
    // bytes and fails only when it is published (upstream PR #1860).
    if (detected.mime === 'video/mp4' && !(await isCompleteMp4(value.buffer))) {
      throw new BadRequestException(INCOMPLETE_MP4);
    }

    const postable = await toPostableImage(
      value.buffer,
      detected.mime,
      detected.ext
    ).catch(() => {
      throw new BadRequestException(UNSUPPORTED_FILE_TYPE);
    });
    value.buffer = postable.buffer;
    value.size = postable.buffer.length;
    value.mimetype = postable.mime;
    const safeBase = (value.originalname || 'upload')
      .replace(/\.[^./\\]*$/, '')
      .replace(/[\\/]/g, '_')
      .slice(0, 100) || 'upload';
    value.originalname = `${safeBase}.${postable.ext}`;

    return value;
  }

  private getMaxSize(mimeType: string): number {
    if (mimeType.startsWith('image/')) {
      return 10 * 1024 * 1024; // 10 MB
    } else if (mimeType.startsWith('video/')) {
      return 1024 * 1024 * 1024; // 1 GB
    } else {
      throw new BadRequestException('Unsupported file type.');
    }
  }
}
