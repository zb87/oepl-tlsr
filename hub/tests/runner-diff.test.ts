import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HubDatabase } from '../server/db.js';
import { PluginFetchCache } from '../server/engine/fetchCache.js';
import { HubRunner } from '../server/engine/runner.js';
import type { OeplApClient } from '../server/oepl/client.js';
import { PluginRegistry } from '../server/plugins/registry.js';
import type { EpaperPlugin } from '../server/plugins/sdk.js';
import { ImageStore } from '../server/storage/imageStore.js';
import { UploadStore } from '../server/storage/uploadStore.js';

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) {
    const d = tmpDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Two-stage diffing and content-addressed image deduplication', () => {
  it('skips unchanged data, skips small display when only large-only data changes, and dedups image blobs', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-diff-'));
    tmpDirs.push(tmpDir);

    const db = new HubDatabase(tmpDir);
    const imageStore = new ImageStore(db);
    const uploadStore = new UploadStore(tmpDir);
    const registry = new PluginRegistry();

    let state = { bigText: 'A', smallText: 'SAME' };
    const testPlugin: EpaperPlugin<Record<string, unknown>, typeof state> = {
      id: 'test-diff',
      name: 'Test Diff Plugin',
      version: '1.0.0',
      description: 'Test',
      globalConfigSchema: [],
      dataConfigSchema: [],
      async fetchData() {
        return {
          data: { ...state },
          contentHash: `${state.bigText}:${state.smallText}`,
          summary: `${state.bigText}/${state.smallText}`,
        };
      },
      tiles: [
        {
          id: 'diff-tile',
          name: 'Diff Tile',
          description: 'Diff Tile',
          configSchema: [],
          render(data, rect) {
            const label = rect.width >= 600 ? data.bigText : data.smallText;
            return {
              kind: 'svg',
              svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}">
                <rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/>
                <text x="20" y="60" font-size="28" fill="#000000">${label}</text>
              </svg>`,
            };
          },
        },
      ],
    };
    registry.register(testPlugin);

    const uploads: Array<{ mac: string; bytes: number }> = [];
    const mockTags = [
      {
        mac: 'AA00000000000001',
        alias: 'large-750',
        hwType: 0x36,
        typeName: 'M3 7.5"',
        width: 800,
        height: 480,
        hwColor: 'BWR',
        bpp: 2,
        bufRot: 0,
        capabilities: 8,
        apRotate: 0,
        apLut: 0,
        apInvert: false,
        batteryMv: 3300,
        rssi: -70,
        lqi: 80,
        temperature: 23,
        apHash: '',
        pending: 0,
        lastSeen: 1000,
      },
      {
        mac: 'BB00000000000002',
        alias: 'small-266',
        hwType: 0x56,
        typeName: 'HS BWR 2.66"',
        width: 296,
        height: 152,
        hwColor: 'BWR',
        bpp: 2,
        bufRot: 1,
        capabilities: 8,
        apRotate: 0,
        apLut: 0,
        apInvert: false,
        batteryMv: 3200,
        rssi: -75,
        lqi: 70,
        temperature: 23,
        apHash: '',
        pending: 0,
        lastSeen: 1000,
      },
    ];
    db.upsertTagCache(mockTags);

    const fakeApClient = {
      fetchAllTags: async () => mockTags,
      fetchApStats: async () => ({ alias: 'MOCK', hw: 'MOCK', online: true, channel: 27, tags: 2, pending: 0 }),
      uploadRaw: async (mac: string, payload: Uint8Array) => {
        uploads.push({ mac, bytes: payload.length });
        return 'Ok, saved';
      },
    } as unknown as OeplApClient;

    const layout = db.createLayout({
      id: 'layout-diff',
      name: 'Diff Layout',
      tree: { id: 'tdiff', kind: 'tile', pluginId: 'test-diff', tileType: 'diff-tile', config: {} },
    });
    db.upsertBinding('AA00000000000001', { layoutId: layout.id });
    db.upsertBinding('BB00000000000002', { layoutId: layout.id });

    const runner = new HubRunner(db, registry, fakeApClient, imageStore, uploadStore, new PluginFetchCache(0));

    // Run 1: both push
    const r1 = await runner.runLayout(layout.id, 'schedule', false);
    expect(r1.status).toBe('ok');
    expect(uploads).toHaveLength(2);

    // Run 2: same state -> Stage 1 skips both
    const r2 = await runner.runLayout(layout.id, 'schedule', false);
    expect(r2.status).toBe('unchanged');
    expect(r2.details.every((d) => d.action === 'skipped' && d.reason === 'data_unchanged')).toBe(true);
    expect(uploads).toHaveLength(2);

    // Run 3: only bigText changes -> Stage 2 skips small display (bitmap unchanged), pushes large
    state = { bigText: 'B', smallText: 'SAME' };
    const r3 = await runner.runLayout(layout.id, 'schedule', false);
    expect(r3.status).toBe('ok');
    expect(uploads).toHaveLength(3);
    expect(uploads[2].mac).toBe('AA00000000000001');
    const smallDetail = r3.details.find((d) => d.mac === 'BB00000000000002');
    expect(smallDetail?.action).toBe('skipped');
    expect(smallDetail?.reason).toBe('bitmap_unchanged');

    // Run 4: Force push on unchanged small display -> uploads again, but image_blobs remains deduplicated on disk
    const r4 = await runner.runLayout(layout.id, 'force', true);
    expect(r4.status).toBe('ok');
    expect(uploads).toHaveLength(5);

    const histSmall = db.listDisplayImageHistory('BB00000000000002');
    expect(histSmall).toHaveLength(2);
    expect(histSmall[0].payloadHash).toBe(histSmall[1].payloadHash);

    const blobCount = (db.db.prepare('SELECT COUNT(*) AS cnt FROM image_blobs').get() as { cnt: number }).cnt;
    expect(blobCount).toBe(3);

    db.close();
  });
});
