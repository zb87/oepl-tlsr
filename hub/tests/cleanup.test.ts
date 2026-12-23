import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHubApp, type HubAppContext } from '../server/app.js';
import { DEFAULT_TEMP_FILE_MIN_AGE_MS } from '../server/engine/cleanup.js';
import { encodeRgbaToPng } from '../server/oepl/png.js';

const tmpDirs: string[] = [];
const apps: HubAppContext[] = [];

afterEach(() => {
  while (apps.length) apps.pop()!.shutdown();
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function hashHex(seed: string): string {
  return crypto.createHash('md5').update(seed).digest('hex');
}

function saveBlob(ctx: HubAppContext, seed: string): string {
  const hash = hashHex(seed);
  ctx.imageStore.saveImageBlob(
    {
      payloadHash: hash,
      datatype: 0x31,
      formatLabel: 'G5',
      payloadBytes: 4,
      rawBytes: 8,
      width: 2,
      height: 2,
      colorMode: 'bwr',
      rotate: 0,
      dither: 0,
      invert: false,
      pluginId: 'test',
      contentHash: seed,
    },
    new Uint8Array([1, 2, 3, 4]),
    new Uint8Array([5, 6, 7, 8])
  );
  return hash;
}

function makeTempFile(filePath: string, mtimeMs: number, content = 'temp'): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  const d = new Date(mtimeMs);
  fs.utimesSync(filePath, d, d);
}

describe('Daily Cleanup Job', () => {
  it('removes stale temporary files while preserving fresh temp files, DB files, and real assets', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-cleanup-tmp-'));
    tmpDirs.push(tmpDir);

    const ctx = await createHubApp({
      dataDir: tmpDir,
      skipInitialSync: true,
      haOptions: { enableAutoConnect: false },
    });
    apps.push(ctx);

    const nowMs = Date.UTC(2026, 11, 23, 3, 0, 0);
    const staleMs = nowMs - DEFAULT_TEMP_FILE_MIN_AGE_MS - 60_000;
    const freshMs = nowMs - 60_000;

    // Real assets that must remain
    const keptHash = saveBlob(ctx, 'real-blob');
    ctx.db.insertDisplayImageHistory({
      mac: 'AA:BB:CC:00:00:FF',
      layoutId: 'default-weather-420',
      sourceLabel: 'test',
      payloadHash: keptHash,
      contentHash: 'real-blob',
      trigger: 'manual',
      lut: 1,
      pushedAt: new Date(staleMs).toISOString(),
    });
    const keptCache = path.join(tmpDir, 'cache', 'meteoswiss-plz.json');
    makeTempFile(keptCache, staleMs, '{}');

    // Stale temp files that must be deleted
    const staleImgTmp = path.join(tmpDir, 'images', keptHash.slice(0, 2), `${keptHash}.bin.tmp.123.456`);
    const staleUploadTmp = path.join(tmpDir, 'uploads', 'aa', 'deadbeef.png.tmp.999.1');
    const staleCacheTmp = path.join(tmpDir, 'cache', 'meteoswiss-plz.json.tmp');
    const staleTmpDirFile = path.join(tmpDir, 'tmp', 'nested', 'scratch.dat');
    const staleTempDirFile = path.join(tmpDir, 'temp', 'work.bin');
    for (const p of [staleImgTmp, staleUploadTmp, staleCacheTmp, staleTmpDirFile, staleTempDirFile]) {
      makeTempFile(p, staleMs);
    }

    // Fresh temp file within grace period must remain
    const freshTmp = path.join(tmpDir, 'images', keptHash.slice(0, 2), `${keptHash}.png.tmp.123.789`);
    makeTempFile(freshTmp, freshMs);

    // Orphan image file (old & not in DB) should be deleted
    const orphanHash = hashHex('orphan-disk-only');
    const orphanBin = path.join(tmpDir, 'images', orphanHash.slice(0, 2), `${orphanHash}.bin`);
    makeTempFile(orphanBin, staleMs);

    const report = ctx.runDailyCleanup({ nowMs });
    expect(report.tempFilesRemoved).toBe(5);
    expect(report.imageFilesRemoved).toBe(1);

    for (const p of [staleImgTmp, staleUploadTmp, staleCacheTmp, staleTmpDirFile, staleTempDirFile, orphanBin]) {
      expect(fs.existsSync(p)).toBe(false);
    }
    expect(fs.existsSync(path.join(tmpDir, 'tmp', 'nested'))).toBe(false);
    expect(fs.existsSync(freshTmp)).toBe(true);
    expect(fs.existsSync(keptCache)).toBe(true);
    expect(ctx.imageStore.getImageFilePath(keptHash, 'bin')).not.toBeNull();
    expect(fs.existsSync(path.join(tmpDir, 'epaper-hub.db'))).toBe(true);
  });

  it('removes activity logs older than 30 days and keeps newer logs', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-cleanup-logs-'));
    tmpDirs.push(tmpDir);

    const ctx = await createHubApp({
      dataDir: tmpDir,
      skipInitialSync: true,
      haOptions: { enableAutoConnect: false },
    });
    apps.push(ctx);

    const nowMs = Date.UTC(2026, 11, 23, 3, 0, 0);
    const oldTs = new Date(nowMs - 31 * 86_400_000).toISOString();
    const boundaryKeepTs = new Date(nowMs - 29 * 86_400_000).toISOString();
    const recentTs = new Date(nowMs - 3_600_000).toISOString();

    for (const [ts, summary] of [
      [oldTs, 'old-run-1'],
      [new Date(nowMs - 45 * 86_400_000).toISOString(), 'old-run-2'],
      [boundaryKeepTs, 'keep-29d'],
      [recentTs, 'keep-recent'],
    ] as const) {
      ctx.db.insertRunHistory({
        layoutId: 'default-weather-420',
        trigger: 'schedule',
        startedAt: ts,
        finishedAt: ts,
        status: 'ok',
        contentHash: summary,
        summary,
        displaysEvaluated: 1,
        displaysPushed: 1,
        displaysSkipped: 0,
        details: [],
      });
    }

    const report = ctx.runDailyCleanup({ nowMs });
    expect(report.activityLogsRemoved).toBe(2);

    const remaining = ctx.db.listRunHistory(50).map((r) => r.summary);
    expect(remaining).toEqual(['keep-recent', 'keep-29d']);
  });

  it('keeps at most 300 images per display and preserves shared or pinned blobs', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-cleanup-disp-'));
    tmpDirs.push(tmpDir);

    const ctx = await createHubApp({
      dataDir: tmpDir,
      skipInitialSync: true,
      haOptions: { enableAutoConnect: false },
    });
    apps.push(ctx);

    const macA = 'AA:BB:CC:00:00:01';
    const macB = 'AA:BB:CC:00:00:02';
    const baseMs = Date.UTC(2026, 10, 1, 0, 0, 0);

    const hashesA: string[] = [];
    for (let i = 0; i < 305; i++) {
      const hash = saveBlob(ctx, `disp-a-${i}`);
      hashesA.push(hash);
      ctx.db.insertDisplayImageHistory({
        mac: macA,
        layoutId: 'default-weather-420',
        sourceLabel: 'test',
        payloadHash: hash,
        contentHash: `c-${i}`,
        trigger: 'schedule',
        lut: 1,
        pushedAt: new Date(baseMs + i * 1000).toISOString(),
      });
    }

    // Oldest 5 blobs for A:
    // index 0 -> unreferenced after pruning (must be deleted from DB and disk)
    // index 1 -> also referenced by Display B (must survive)
    // index 2 -> also referenced by layout_displayed_content (must survive)
    // index 3 -> referenced by tag_trigger_state.pre_trigger_blob_hash (must survive)
    // index 4 -> referenced by display_bindings.last_pushed_bitmap_hash (must survive)
    const unrefHash = hashesA[0];
    const sharedBHash = hashesA[1];
    const sharedLayoutHash = hashesA[2];
    const pinnedPreTrigHash = hashesA[3];
    const pinnedBindingHash = hashesA[4];

    for (let i = 0; i < 5; i++) {
      const h = i === 0 ? sharedBHash : saveBlob(ctx, `disp-b-${i}`);
      ctx.db.insertDisplayImageHistory({
        mac: macB,
        layoutId: 'default-weather-420',
        sourceLabel: 'test',
        payloadHash: h,
        contentHash: `b-${i}`,
        trigger: 'schedule',
        lut: 1,
        pushedAt: new Date(baseMs + i * 1000).toISOString(),
      });
    }

    ctx.db.insertLayoutDisplayedContent({
      layoutId: 'default-weather-420',
      layoutVersion: 1,
      mac: macA,
      payloadHash: sharedLayoutHash,
      contentHash: 'layout-shared',
      trigger: 'manual',
      isMock: false,
      displayedAt: new Date(baseMs + 500_000).toISOString(),
    });

    ctx.db.db
      .prepare(
        `INSERT INTO tag_trigger_state (mac, pre_trigger_blob_hash) VALUES (?, ?)`
      )
      .run(macA, pinnedPreTrigHash);

    ctx.db.db
      .prepare(
        `INSERT INTO display_bindings (mac, last_pushed_bitmap_hash, updated_at) VALUES (?, ?, ?)`
      )
      .run(macB, pinnedBindingHash, new Date(baseMs).toISOString());

    const report = ctx.runDailyCleanup({ nowMs: baseMs + 1_000_000 });
    expect(report.displayHistoryRowsRemoved).toBe(5);
    expect(ctx.db.countDisplayImageHistory(macA)).toBe(300);
    expect(ctx.db.countDisplayImageHistory(macB)).toBe(5);

    expect(ctx.db.getImageBlob(unrefHash)).toBeUndefined();
    expect(ctx.imageStore.getImageFilePath(unrefHash, 'bin')).toBeNull();
    expect(ctx.imageStore.getImageFilePath(unrefHash, 'png')).toBeNull();
    expect(report.imageBlobsRemoved).toBe(1);
    expect(report.imageFilesRemoved).toBe(2);

    for (const keepHash of [sharedBHash, sharedLayoutHash, pinnedPreTrigHash, pinnedBindingHash, hashesA[5]]) {
      expect(ctx.db.getImageBlob(keepHash)).toBeDefined();
      expect(ctx.imageStore.getImageFilePath(keepHash, 'bin')).not.toBeNull();
      expect(ctx.imageStore.getImageFilePath(keepHash, 'png')).not.toBeNull();
    }
  });

  it('keeps at most 500 images per layout, deletes emptied old versions and orphaned uploads, and keeps active version', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-cleanup-layout-'));
    tmpDirs.push(tmpDir);

    const ctx = await createHubApp({
      dataDir: tmpDir,
      skipInitialSync: true,
      haOptions: { enableAutoConnect: false },
    });
    apps.push(ctx);

    const pngBytes = encodeRgbaToPng(
      new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]),
      2,
      2
    );
    const uploaded = ctx.uploadStore.saveImage(pngBytes, 'v1-only.png');

    // Layout 1 starts at v1 using uploaded image
    ctx.db.createLayout({
      id: 'cleanup-layout-1',
      name: 'Cleanup Layout 1',
      tree: {
        id: 't-img',
        kind: 'tile',
        pluginId: 'predefined-image',
        tileType: 'image',
        config: { imageId: uploaded.imageId, fitMode: 'contain', background: 'white', dither: '0' },
      },
    });
    // v2 removes the uploaded image
    ctx.db.updateLayout('cleanup-layout-1', {
      tree: {
        id: 't-v2',
        kind: 'tile',
        pluginId: 'basic-widgets',
        tileType: 'custom-text',
        config: { text: 'v2' },
      },
    });
    // v3 is current
    ctx.db.updateLayout('cleanup-layout-1', {
      tree: {
        id: 't-v3',
        kind: 'tile',
        pluginId: 'basic-widgets',
        tileType: 'custom-text',
        config: { text: 'v3' },
      },
    });

    // Layout 2 is newly created at v1 (current) with 0 history images
    ctx.db.createLayout({
      id: 'cleanup-layout-2',
      name: 'Empty Current Layout',
      tree: {
        id: 't-l2',
        kind: 'tile',
        pluginId: 'basic-widgets',
        tileType: 'custom-text',
        config: { text: 'empty' },
      },
    });

    const baseMs = Date.UTC(2026, 10, 1, 0, 0, 0);
    const v1Hashes: string[] = [];
    const v2Hashes: string[] = [];
    const v3Hashes: string[] = [];

    // 10 oldest in v1, 10 middle in v2, 495 newest in v3 (total = 515)
    for (let i = 0; i < 10; i++) {
      const h = saveBlob(ctx, `l1-v1-${i}`);
      v1Hashes.push(h);
      ctx.db.insertLayoutDisplayedContent({
        layoutId: 'cleanup-layout-1',
        layoutVersion: 1,
        payloadHash: h,
        contentHash: `v1-${i}`,
        trigger: 'schedule',
        isMock: false,
        displayedAt: new Date(baseMs + i * 1000).toISOString(),
      });
    }
    for (let i = 0; i < 10; i++) {
      const h = saveBlob(ctx, `l1-v2-${i}`);
      v2Hashes.push(h);
      ctx.db.insertLayoutDisplayedContent({
        layoutId: 'cleanup-layout-1',
        layoutVersion: 2,
        payloadHash: h,
        contentHash: `v2-${i}`,
        trigger: 'schedule',
        isMock: false,
        displayedAt: new Date(baseMs + (10 + i) * 1000).toISOString(),
      });
    }
    for (let i = 0; i < 495; i++) {
      const h = saveBlob(ctx, `l1-v3-${i}`);
      v3Hashes.push(h);
      ctx.db.insertLayoutDisplayedContent({
        layoutId: 'cleanup-layout-1',
        layoutVersion: 3,
        payloadHash: h,
        contentHash: `v3-${i}`,
        trigger: 'schedule',
        isMock: false,
        displayedAt: new Date(baseMs + (20 + i) * 1000).toISOString(),
      });
    }

    // 1st cleanup: 515 -> 500 (drops all 10 of v1 and oldest 5 of v2)
    const r1 = ctx.runDailyCleanup({ nowMs: baseMs + 2_000_000 });
    expect(r1.layoutHistoryRowsRemoved).toBe(15);
    expect(r1.layoutVersionsRemoved).toBe(1);
    expect(r1.orphanUploadImagesRemoved).toBe(1);
    expect(r1.imageBlobsRemoved).toBe(15);
    expect(r1.imageFilesRemoved).toBe(30);

    expect(ctx.db.countLayoutDisplayedContent('cleanup-layout-1')).toBe(500);
    expect(ctx.db.countLayoutDisplayedContent('cleanup-layout-1', 2)).toBe(5);
    expect(ctx.db.countLayoutDisplayedContent('cleanup-layout-1', 3)).toBe(495);

    expect(ctx.db.getLayoutVersionRow('cleanup-layout-1', 1)).toBeUndefined();
    expect(ctx.db.getLayoutVersionRow('cleanup-layout-1', 2)).toBeDefined();
    expect(ctx.db.getLayoutVersionRow('cleanup-layout-1', 3)).toBeDefined();
    expect(ctx.db.getLayoutVersionRow('cleanup-layout-2', 1)).toBeDefined();
    expect(ctx.uploadStore.getImage(uploaded.imageId)).toBeNull();

    for (const h of [...v1Hashes, ...v2Hashes.slice(0, 5)]) {
      expect(ctx.imageStore.getImageFilePath(h, 'bin')).toBeNull();
      expect(ctx.imageStore.getImageFilePath(h, 'png')).toBeNull();
    }
    for (const h of [...v2Hashes.slice(5), ...v3Hashes]) {
      expect(ctx.imageStore.getImageFilePath(h, 'bin')).not.toBeNull();
    }

    // Add 5 more images to v3 and run cleanup again -> v2 loses its last 5 images and is deleted
    for (let i = 495; i < 500; i++) {
      const h = saveBlob(ctx, `l1-v3-${i}`);
      ctx.db.insertLayoutDisplayedContent({
        layoutId: 'cleanup-layout-1',
        layoutVersion: 3,
        payloadHash: h,
        contentHash: `v3-${i}`,
        trigger: 'schedule',
        isMock: false,
        displayedAt: new Date(baseMs + (20 + i) * 1000).toISOString(),
      });
    }

    const r2 = ctx.runDailyCleanup({ nowMs: baseMs + 3_000_000 });
    expect(r2.layoutHistoryRowsRemoved).toBe(5);
    expect(r2.layoutVersionsRemoved).toBe(1);
    expect(ctx.db.getLayoutVersionRow('cleanup-layout-1', 2)).toBeUndefined();
    expect(ctx.db.getLayoutVersionRow('cleanup-layout-1', 3)).toBeDefined();
    expect(ctx.db.getLayoutVersionRow('cleanup-layout-2', 1)).toBeDefined();
  });

  it('starts and stops the daily cleanup background cron cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-cleanup-cron-'));
    tmpDirs.push(tmpDir);

    const ctx = await createHubApp({
      dataDir: tmpDir,
      skipInitialSync: true,
      haOptions: { enableAutoConnect: false },
    });
    apps.push(ctx);

    expect(() => ctx.startBackgroundTasks()).not.toThrow();
    expect(() => ctx.shutdown()).not.toThrow();
    apps.pop();
  });
});
