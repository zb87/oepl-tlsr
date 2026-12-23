import fs from 'node:fs';
import path from 'node:path';
import { normalizeLayoutNode } from '../../shared/layoutTree.js';
import type { HubDatabase } from '../db.js';
import type { ImageStore } from '../storage/imageStore.js';
import type { HubRunner } from './runner.js';

export const DEFAULT_CLEANUP_CRON = '0 3 * * *';
export const DEFAULT_ACTIVITY_LOG_MAX_AGE_DAYS = 30;
export const DEFAULT_MAX_IMAGES_PER_DISPLAY = 300;
export const DEFAULT_MAX_IMAGES_PER_LAYOUT = 500;
export const DEFAULT_TEMP_FILE_MIN_AGE_MS = 10 * 60 * 1000;

const SQLITE_PROTECTED_FILES = new Set([
  'epaper-hub.db',
  'epaper-hub.db-wal',
  'epaper-hub.db-shm',
  'epaper-hub.db-journal',
]);
const TEMP_FILE_RE = /\.tmp(?:\.|$)/i;
const IMAGE_BLOB_FILE_RE = /^([0-9a-f]{32})\.(bin|png)$/i;
const TEMP_DIR_NAMES = new Set(['tmp', 'temp']);

export interface DailyCleanupOptions {
  nowMs?: number;
  activityLogMaxAgeDays?: number;
  maxImagesPerDisplay?: number;
  maxImagesPerLayout?: number;
  tempFileMinAgeMs?: number;
}

export interface DailyCleanupReport {
  ranAt: string;
  tempFilesRemoved: number;
  activityLogsRemoved: number;
  displayHistoryRowsRemoved: number;
  layoutHistoryRowsRemoved: number;
  layoutVersionsRemoved: number;
  imageBlobsRemoved: number;
  imageFilesRemoved: number;
  orphanUploadImagesRemoved: number;
}

function safeReaddir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function isOldEnough(filePath: string, cutoffMs: number): boolean {
  try {
    return fs.statSync(filePath).mtimeMs <= cutoffMs;
  } catch {
    return false;
  }
}

function removeEmptySubdirs(dir: string): void {
  for (const entry of safeReaddir(dir)) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const sub = path.join(dir, entry.name);
    removeEmptySubdirs(sub);
    try {
      if (fs.readdirSync(sub).length === 0) {
        fs.rmdirSync(sub);
      }
    } catch {
      // ignore non-empty or concurrently modified directory
    }
  }
}

export function removeTempFiles(dataDir: string, nowMs: number, minAgeMs: number): number {
  const root = path.resolve(dataDir);
  const cutoffMs = nowMs - Math.max(0, minAgeMs);
  let removed = 0;

  const walk = (dir: string, insideTempDir: boolean) => {
    for (const entry of safeReaddir(dir)) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const isTempSubdir =
          insideTempDir || (dir === root && TEMP_DIR_NAMES.has(entry.name.toLowerCase()));
        walk(fullPath, isTempSubdir);
        continue;
      }
      if (!entry.isFile()) continue;
      if (dir === root && SQLITE_PROTECTED_FILES.has(entry.name)) continue;

      if ((insideTempDir || TEMP_FILE_RE.test(entry.name)) && isOldEnough(fullPath, cutoffMs)) {
        try {
          fs.unlinkSync(fullPath);
          removed++;
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            console.warn(`[cleanup] Failed to remove temp file ${fullPath}:`, err);
          }
        }
      }
    }
  };

  walk(root, false);

  for (const tempName of TEMP_DIR_NAMES) {
    const tempRoot = path.join(root, tempName);
    if (fs.existsSync(tempRoot)) {
      try {
        if (fs.lstatSync(tempRoot).isDirectory()) {
          removeEmptySubdirs(tempRoot);
        }
      } catch {
        // ignore
      }
    }
  }

  return removed;
}

export function removeOrphanImageFiles(
  dataDir: string,
  knownHashes: Set<string>,
  nowMs: number,
  minAgeMs: number
): number {
  const imagesRoot = path.join(path.resolve(dataDir), 'images');
  if (!fs.existsSync(imagesRoot)) return 0;
  const cutoffMs = nowMs - Math.max(0, minAgeMs);
  let removed = 0;

  for (const shardEntry of safeReaddir(imagesRoot)) {
    if (!shardEntry.isDirectory() || shardEntry.isSymbolicLink()) continue;
    const shardDir = path.join(imagesRoot, shardEntry.name);
    for (const fileEntry of safeReaddir(shardDir)) {
      if (!fileEntry.isFile() || fileEntry.isSymbolicLink()) continue;
      const m = IMAGE_BLOB_FILE_RE.exec(fileEntry.name);
      if (!m) continue;
      const hash = m[1].toLowerCase();
      if (knownHashes.has(hash)) continue;
      const fullPath = path.join(shardDir, fileEntry.name);
      if (!isOldEnough(fullPath, cutoffMs)) continue;
      try {
        fs.unlinkSync(fullPath);
        removed++;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          console.warn(`[cleanup] Failed to remove orphan image file ${fullPath}:`, err);
        }
      }
    }
    try {
      if (fs.readdirSync(shardDir).length === 0) {
        fs.rmdirSync(shardDir);
      }
    } catch {
      // ignore non-empty shard dir
    }
  }

  return removed;
}

export function runDailyCleanup(
  deps: { db: HubDatabase; imageStore: ImageStore; runner: HubRunner },
  opts?: DailyCleanupOptions
): DailyCleanupReport {
  const { db, imageStore, runner } = deps;
  const nowMs = opts?.nowMs ?? Date.now();
  const activityLogMaxAgeDays =
    opts?.activityLogMaxAgeDays ?? DEFAULT_ACTIVITY_LOG_MAX_AGE_DAYS;
  const maxImagesPerDisplay =
    opts?.maxImagesPerDisplay ?? DEFAULT_MAX_IMAGES_PER_DISPLAY;
  const maxImagesPerLayout =
    opts?.maxImagesPerLayout ?? DEFAULT_MAX_IMAGES_PER_LAYOUT;
  const tempFileMinAgeMs =
    opts?.tempFileMinAgeMs ?? DEFAULT_TEMP_FILE_MIN_AGE_MS;

  const tempFilesRemoved = removeTempFiles(db.dataDir, nowMs, tempFileMinAgeMs);

  const cutoffIso = new Date(nowMs - activityLogMaxAgeDays * 86_400_000).toISOString();
  const activityLogsRemoved = db.pruneRunHistoryOlderThan(cutoffIso);

  const displayHistoryRowsRemoved = db.pruneDisplayImageHistory(maxImagesPerDisplay);
  const layoutHistoryRowsRemoved = db.pruneLayoutDisplayedContent(maxImagesPerLayout);

  const removedVersions = db.pruneEmptyOldLayoutVersions();
  const candidateUploadIds = new Set<string>();
  for (const ver of removedVersions) {
    try {
      const tree = normalizeLayoutNode(JSON.parse(ver.tree_json));
      for (const id of runner.collectImageIdsFromTree(tree)) {
        candidateUploadIds.add(id);
      }
    } catch {
      // ignore malformed tree_json
    }
  }
  let orphanUploadImagesRemoved = 0;
  for (const imgId of candidateUploadIds) {
    if (runner.cleanupUnreferencedUpload(imgId)) {
      orphanUploadImagesRemoved++;
    }
  }

  const removedBlobs = db.pruneUnreferencedImageBlobs();
  let imageFilesRemoved = 0;
  for (const blob of removedBlobs) {
    imageFilesRemoved += imageStore.deleteImageBlobFiles(blob);
  }
  imageFilesRemoved += removeOrphanImageFiles(
    db.dataDir,
    db.listImageBlobHashes(),
    nowMs,
    tempFileMinAgeMs
  );

  const report: DailyCleanupReport = {
    ranAt: new Date(nowMs).toISOString(),
    tempFilesRemoved,
    activityLogsRemoved,
    displayHistoryRowsRemoved,
    layoutHistoryRowsRemoved,
    layoutVersionsRemoved: removedVersions.length,
    imageBlobsRemoved: removedBlobs.length,
    imageFilesRemoved,
    orphanUploadImagesRemoved,
  };

  console.log(
    `[cleanup] Daily cleanup completed: temp=${report.tempFilesRemoved}, ` +
      `logs=${report.activityLogsRemoved}, displayHist=${report.displayHistoryRowsRemoved}, ` +
      `layoutHist=${report.layoutHistoryRowsRemoved}, layoutVersions=${report.layoutVersionsRemoved}, ` +
      `blobs=${report.imageBlobsRemoved}, blobFiles=${report.imageFilesRemoved}, ` +
      `uploads=${report.orphanUploadImagesRemoved}`
  );

  return report;
}
