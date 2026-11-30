import { BadRequestException } from '@nestjs/common';
import { createHash } from 'crypto';

export const STYLE_IMAGE_BUCKET = 'stitchflow-style-images';
export const STYLE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export interface StyleImageFileInput {
  buffer: Buffer;
  size: number;
  mimetype: string;
}

export interface ValidatedStyleImage {
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
  extension: 'jpg' | 'png' | 'webp';
  sizeBytes: number;
  sha256: string;
}

/** Validates style reference image magic bytes, MIME type, and 5 MB limit. */
export function validateStyleImageFile(file: StyleImageFileInput | undefined): ValidatedStyleImage {
  if (!file?.buffer || file.buffer.length === 0 || file.buffer.length > STYLE_IMAGE_MAX_BYTES) {
    throw new BadRequestException('Style reference image is missing or exceeds 5 MB limit');
  }
  const buf = file.buffer;
  const sha256 = createHash('sha256').update(buf).digest('hex');

  const isPng =
    buf.length >= 24 &&
    buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (isPng && file.mimetype === 'image/png') {
    return { contentType: 'image/png', extension: 'png', sizeBytes: buf.length, sha256 };
  }

  const isJpeg =
    buf.length >= 8 &&
    buf[0] === 0xff &&
    buf[1] === 0xd8 &&
    buf[2] === 0xff &&
    buf[buf.length - 2] === 0xff &&
    buf[buf.length - 1] === 0xd9;
  if (isJpeg && file.mimetype === 'image/jpeg') {
    return { contentType: 'image/jpeg', extension: 'jpg', sizeBytes: buf.length, sha256 };
  }

  const isWebp =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP';
  if (isWebp && file.mimetype === 'image/webp') {
    return { contentType: 'image/webp', extension: 'webp', sizeBytes: buf.length, sha256 };
  }

  throw new BadRequestException('Style image must be a valid JPEG, PNG, or WebP file');
}

/** Builds a factory- and style-scoped storage object path with traversal guards. */
export function buildStyleImageObjectPath(
  factoryId: string,
  styleId: string,
  versionId: string,
  extension: 'jpg' | 'png' | 'webp',
): string {
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRe.test(factoryId) || !uuidRe.test(styleId) || !uuidRe.test(versionId)) {
    throw new BadRequestException('Invalid identifier for style image storage path');
  }
  return `factories/${factoryId}/styles/${styleId}/${versionId}.${extension}`;
}
