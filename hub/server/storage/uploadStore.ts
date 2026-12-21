import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_UPLOAD_IMAGE_BYTES = 16 * 1024 * 1024;
const IMAGE_ID_RE = /^[0-9a-f]{32}$/;

export type SupportedUploadMimeType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/svg+xml';
export type SupportedUploadExt = 'png' | 'jpg' | 'gif' | 'svg';

export interface DetectedImageFormat {
  mimeType: SupportedUploadMimeType;
  ext: SupportedUploadExt;
}

const FORMAT_ENTRIES: DetectedImageFormat[] = [
  { mimeType: 'image/png', ext: 'png' },
  { mimeType: 'image/jpeg', ext: 'jpg' },
  { mimeType: 'image/gif', ext: 'gif' },
  { mimeType: 'image/svg+xml', ext: 'svg' },
];

export interface SavedUploadResult {
  imageId: string;
  mimeType: SupportedUploadMimeType;
  ext: SupportedUploadExt;
  fileName: string;
  bytes: number;
}

export interface StoredUploadFile {
  imageId: string;
  mimeType: SupportedUploadMimeType;
  ext: SupportedUploadExt;
  filePath: string;
  buffer: Uint8Array;
}

/**
 * Validates magic bytes (PNG/JPEG/GIF) or SVG markup and enforces the 16 MiB limit.
 */
export function detectImageFormat(buf: Uint8Array): DetectedImageFormat | null {
  if (!buf || buf.length === 0 || buf.length > MAX_UPLOAD_IMAGE_BYTES) {
    return null;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }

  // JPEG: FF D8 FF
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }

  // GIF: GIF87a / GIF89a
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return { mimeType: 'image/gif', ext: 'gif' };
  }

  // SVG: UTF-8 text starting with optional BOM / whitespace / XML decl / comments and containing <svg
  const headSlice = buf.subarray(0, Math.min(buf.length, 4096));
  // Reject obvious binary NUL bytes
  for (let i = 0; i < headSlice.length; i++) {
    if (headSlice[i] === 0) return null;
  }
  const headText = Buffer.from(headSlice)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart();
  if (/^(?:<\?xml[\s\S]*?\?>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[\s\S]*?>\s*)*<svg[\s>/]/i.test(headText)) {
    return { mimeType: 'image/svg+xml', ext: 'svg' };
  }

  return null;
}

/**
 * Decodes a data:image/... URI into raw bytes.
 */
export function parseDataUrlImage(dataUrl: string): Uint8Array {
  const match = /^data:(image\/(?:png|jpeg|jpg|gif|svg\+xml))(?:;charset=[^;,]+)?(?:;(base64))?,([\s\S]+)$/i.exec(
    dataUrl.trim()
  );
  if (!match) {
    throw new Error('Invalid image data URL; expected PNG, JPEG, GIF, or SVG data URL');
  }
  const isBase64 = Boolean(match[2]);
  const payload = match[3];
  const buf = isBase64
    ? Buffer.from(payload, 'base64')
    : Buffer.from(decodeURIComponent(payload), 'utf8');
  if (buf.length === 0) {
    throw new Error('Image data URL is empty');
  }
  if (buf.length > MAX_UPLOAD_IMAGE_BYTES) {
    throw new Error(`Uploaded image exceeds maximum size of ${MAX_UPLOAD_IMAGE_BYTES} bytes`);
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * Reads an uploaded source image directly from `<dataDir>/uploads/<shard>/<imageId>.<ext>`.
 */
export function readUploadedImageFromDataDir(dataDir: string, imageId: string): StoredUploadFile | null {
  const clean = String(imageId || '').trim().toLowerCase();
  if (!IMAGE_ID_RE.test(clean)) {
    return null;
  }
  const shardDir = path.join(path.resolve(dataDir), 'uploads', clean.slice(0, 2));
  for (const entry of FORMAT_ENTRIES) {
    const filePath = path.join(shardDir, `${clean}.${entry.ext}`);
    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath);
      return {
        imageId: clean,
        mimeType: entry.mimeType,
        ext: entry.ext,
        filePath,
        buffer: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      };
    }
  }
  return null;
}

function sanitizeFileName(rawName: string | undefined, fallbackExt: SupportedUploadExt): string {
  const base = path.basename(String(rawName || '').trim()).replace(/[\r\n\0]/g, '');
  if (!base) {
    return `image.${fallbackExt}`;
  }
  return base.slice(0, 180);
}

/**
 * Content-addressed source image store under `<dataDir>/uploads/`.
 */
export class UploadStore {
  private readonly uploadsDir: string;

  constructor(private readonly dataDir: string) {
    this.uploadsDir = path.join(path.resolve(dataDir), 'uploads');
    fs.mkdirSync(this.uploadsDir, { recursive: true });
  }

  private filePathFor(imageId: string, ext: SupportedUploadExt): string {
    const clean = imageId.toLowerCase();
    if (!IMAGE_ID_RE.test(clean)) {
      throw new Error(`Invalid image ID: ${imageId}`);
    }
    return path.join(this.uploadsDir, clean.slice(0, 2), `${clean}.${ext}`);
  }

  saveImage(bytes: Uint8Array, originalFileName?: string): SavedUploadResult {
    if (!bytes || bytes.length === 0) {
      throw new Error('Uploaded image is empty');
    }
    if (bytes.length > MAX_UPLOAD_IMAGE_BYTES) {
      throw new Error(`Uploaded image exceeds ${Math.round(MAX_UPLOAD_IMAGE_BYTES / (1024 * 1024))} MiB limit`);
    }
    const fmt = detectImageFormat(bytes);
    if (!fmt) {
      throw new Error('Unsupported or invalid image format; expected PNG, JPEG, GIF, or SVG');
    }

    const imageId = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    const absPath = this.filePathFor(imageId, fmt.ext);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    if (!fs.existsSync(absPath)) {
      const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmpPath, bytes);
      fs.renameSync(tmpPath, absPath);
    }

    return {
      imageId,
      mimeType: fmt.mimeType,
      ext: fmt.ext,
      fileName: sanitizeFileName(originalFileName, fmt.ext),
      bytes: bytes.length,
    };
  }

  getImage(imageId: string): StoredUploadFile | null {
    return readUploadedImageFromDataDir(this.dataDir, imageId);
  }

  deleteImage(imageId: string): boolean {
    const clean = String(imageId || '').trim().toLowerCase();
    if (!IMAGE_ID_RE.test(clean)) {
      return false;
    }
    let deleted = false;
    for (const entry of FORMAT_ENTRIES) {
      const absPath = this.filePathFor(clean, entry.ext);
      if (fs.existsSync(absPath)) {
        fs.unlinkSync(absPath);
        deleted = true;
      }
    }
    return deleted;
  }
}
