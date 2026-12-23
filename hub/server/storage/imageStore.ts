import fs from 'node:fs';
import path from 'node:path';
import type { ColorVariant, DitherMode, Rotation } from '../../shared/types.js';
import type { HubDatabase, ImageBlobRow } from '../db.js';

const HASH_RE = /^[0-9a-f]{32}$/;

export interface SaveBlobMetadata {
  payloadHash: string;
  datatype: number;
  formatLabel: string;
  payloadBytes: number;
  rawBytes: number;
  width: number;
  height: number;
  colorMode: ColorVariant;
  rotate: Rotation;
  dither: DitherMode;
  invert: boolean;
  pluginId: string;
  contentHash: string;
}

export class ImageStore {
  private readonly imagesDir: string;

  constructor(private readonly db: HubDatabase) {
    this.imagesDir = path.join(db.dataDir, 'images');
    fs.mkdirSync(this.imagesDir, { recursive: true });
  }

  private relPaths(hash: string): { binRel: string; pngRel: string; binAbs: string; pngAbs: string } {
    const clean = hash.toLowerCase();
    if (!HASH_RE.test(clean)) {
      throw new Error(`Invalid payload hash: ${hash}`);
    }
    const shard = clean.slice(0, 2);
    const binRel = path.posix.join('images', shard, `${clean}.bin`);
    const pngRel = path.posix.join('images', shard, `${clean}.png`);
    return {
      binRel,
      pngRel,
      binAbs: path.join(this.db.dataDir, binRel),
      pngAbs: path.join(this.db.dataDir, pngRel),
    };
  }

  private writeFileAtomic(absPath: string, data: Uint8Array): void {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    if (fs.existsSync(absPath)) {
      return; // Content-addressed immutable file already exists on disk
    }
    const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, data);
    fs.renameSync(tmpPath, absPath);
  }

  /**
   * Deduplicated content-addressed storage:
   * - If `image_blobs` already has `payloadHash` AND both `.bin`/`.png` exist on disk,
   *   no duplicate bytes are written.
   * - Otherwise writes `.bin` (exact G5/RAW bytes) + `.png` (quantized upright preview) atomically
   *   and inserts metadata into `image_blobs`.
   */
  saveImageBlob(
    meta: SaveBlobMetadata,
    payloadBytes: Uint8Array,
    pngBytes: Uint8Array
  ): { blob: ImageBlobRow; deduplicated: boolean } {
    const hash = meta.payloadHash.toLowerCase();
    const { binRel, pngRel, binAbs, pngAbs } = this.relPaths(hash);
    const existing = this.db.getImageBlob(hash);
    if (existing && fs.existsSync(binAbs) && fs.existsSync(pngAbs)) {
      return { blob: existing, deduplicated: true };
    }

    this.writeFileAtomic(binAbs, payloadBytes);
    this.writeFileAtomic(pngAbs, pngBytes);

    const row: ImageBlobRow = {
      payload_hash: hash,
      datatype: meta.datatype,
      format_label: meta.formatLabel,
      payload_bytes: meta.payloadBytes,
      raw_bytes: meta.rawBytes,
      width: meta.width,
      height: meta.height,
      color_mode: meta.colorMode,
      rotate: meta.rotate,
      dither: meta.dither,
      invert: meta.invert ? 1 : 0,
      plugin_id: meta.pluginId,
      content_hash: meta.contentHash,
      bin_path: binRel,
      png_path: pngRel,
      created_at: existing?.created_at ?? new Date().toISOString(),
    };

    if (!existing) {
      this.db.insertImageBlobIgnore(row);
    }

    return { blob: this.db.getImageBlob(hash) ?? row, deduplicated: Boolean(existing) };
  }

  getImageFilePath(hash: string, ext: 'png' | 'bin'): string | null {
    const clean = hash.toLowerCase();
    if (!HASH_RE.test(clean)) return null;
    const { binAbs, pngAbs } = this.relPaths(clean);
    const abs = ext === 'png' ? pngAbs : binAbs;
    return fs.existsSync(abs) ? abs : null;
  }

  deleteImageBlobFiles(blob: {
    payload_hash: string;
    bin_path?: string;
    png_path?: string;
  }): number {
    const imagesRoot = path.resolve(this.imagesDir);
    const imagesPrefix = imagesRoot + path.sep;
    const targets: string[] = [];

    if (blob.bin_path) {
      targets.push(path.resolve(this.db.dataDir, blob.bin_path));
    }
    if (blob.png_path) {
      targets.push(path.resolve(this.db.dataDir, blob.png_path));
    }
    if (targets.length === 0) {
      try {
        const { binAbs, pngAbs } = this.relPaths(blob.payload_hash);
        targets.push(path.resolve(binAbs), path.resolve(pngAbs));
      } catch {
        return 0;
      }
    }

    let removed = 0;
    const shardDirs = new Set<string>();
    for (const abs of targets) {
      if (!abs.startsWith(imagesPrefix)) continue;
      try {
        fs.unlinkSync(abs);
        removed++;
        shardDirs.add(path.dirname(abs));
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw err;
        }
      }
    }

    for (const dir of shardDirs) {
      if (!dir.startsWith(imagesPrefix)) continue;
      try {
        if (fs.readdirSync(dir).length === 0) {
          fs.rmdirSync(dir);
        }
      } catch {
        // ignore missing or non-empty shard directory
      }
    }

    return removed;
  }
}
