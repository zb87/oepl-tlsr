import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createHubApp, type HubAppContext } from '../server/app.js';
import type { OeplApClient } from '../server/oepl/client.js';
import type { EpaperPlugin } from '../server/plugins/sdk.js';

const tmpDirs: string[] = [];
const apps: HubAppContext[] = [];

afterEach(() => {
  while (apps.length) apps.pop()!.shutdown();
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function makeMockTag(mac: string, alias: string, width = 400, height = 300) {
  return {
    mac,
    alias,
    hwType: 0x63,
    typeName: 'TLSR 4.2"',
    width,
    height,
    hwColor: 'BWR',
    bpp: 2,
    bufRot: 0,
    capabilities: 8,
    apRotate: 0,
    apLut: 0,
    apInvert: false,
    batteryMv: 3300,
    rssi: -68,
    lqi: 90,
    temperature: 22,
    apHash: '',
    pending: 0,
    lastSeen: 1796300000,
  };
}

function makeMockApClient(tags: ReturnType<typeof makeMockTag>[], uploads: Array<{ mac: string; bytes: number }>) {
  return {
    fetchApStats: async () => ({
      alias: 'OEPL-AP-TEST',
      hw: 'ESP32-S3',
      online: true,
      channel: 27,
      tags: tags.length,
      pending: 0,
    }),
    fetchAllTags: async () => tags,
    uploadRaw: async (mac: string, payload: Uint8Array) => {
      uploads.push({ mac, bytes: payload.length });
      return 'Ok';
    },
  } as unknown as OeplApClient;
}

function makeTextPlugin(id: string, liveText: string, mockText: string): EpaperPlugin {
  return {
    id,
    name: id,
    version: '1.0.0',
    description: 'Test plugin with mock scenario',
    globalConfigSchema: [],
    dataConfigSchema: [],
    mockScenarios: [
      {
        id: 'mock-default',
        label: 'Mock Default',
        getData() {
          return {
            data: { text: mockText },
            contentHash: `mock:${mockText}`,
            summary: `MOCK:${mockText}`,
          };
        },
      },
    ],
    async fetchData() {
      return {
        data: { text: liveText },
        contentHash: `live:${liveText}`,
        summary: `LIVE:${liveText}`,
      };
    },
    tiles: [
      {
        id: 'text',
        name: 'Text',
        description: 'Text tile',
        configSchema: [
          { key: 'prefix', label: 'Prefix', type: 'string', default: '' },
        ],
        render(data, rect, config) {
          const d = data as { text: string };
          const prefix = String(config.prefix ?? '');
          return {
            kind: 'svg',
            svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}">
              <rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/>
              <text x="16" y="48" font-size="22" fill="#000000">${prefix}${d.text}</text>
            </svg>`,
            recommendedDither: 0,
          };
        },
      },
    ],
  };
}

function makePngBytes(width = 8, height = 8, rgb: [number, number, number] = [255, 0, 0]): Buffer {
  const rowBytes = width * 4;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (rowBytes + 1);
    raw[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const pxOff = rowOff + 1 + x * 4;
      raw[pxOff] = rgb[0];
      raw[pxOff + 1] = rgb[1];
      raw[pxOff + 2] = rgb[2];
      raw[pxOff + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(raw);

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (b: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('layout versioning & per-version displayed content history', () => {
  it('tracks snapshots across edits, skips no-op saves, lazily generates mock previews once, records real pushes, excludes preview_push, and restores older versions', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-lv-'));
    tmpDirs.push(tmpDir);

    const mockTags = [makeMockTag('AA11223344550001', 'desk-420')];
    const uploads: Array<{ mac: string; bytes: number }> = [];
    const ctx = await createHubApp({
      dataDir: tmpDir,
      apClient: makeMockApClient(mockTags, uploads),
      skipInitialSync: true,
    });
    apps.push(ctx);

    ctx.registry.register(makeTextPlugin('ver-text', 'LIVE_ONE', 'MOCK_ONE'));
    await request(ctx.app).post('/api/tags/sync').expect(200);

    // 1. Create layout -> starts at v1 with empty history
    const createRes = await request(ctx.app)
      .post('/api/layouts')
      .send({
        id: 'ver-layout',
        name: 'Versioned Board',
        canvas: { presetId: '420', width: 400, height: 300, colorMode: 'bwr' },
        style: { dividerStyle: 'solid' },
        tree: { id: 't1', kind: 'tile', pluginId: 'ver-text', tileType: 'text', config: { prefix: 'A:' } },
      })
      .expect(201);

    const v1Layout = createRes.body.layout;
    expect(v1Layout.version).toBe(1);
    expect(v1Layout.versionCount).toBe(1);
    expect(v1Layout.latestPreview).toBeNull();
    expect(v1Layout.displayedContentCount).toBe(0);
    expect(v1Layout.currentVersionDisplayedCount).toBe(0);

    // 2. No-op PUT with identical fields -> does NOT bump version
    const noopRes = await request(ctx.app)
      .put('/api/layouts/ver-layout')
      .send({
        name: v1Layout.name,
        canvas: v1Layout.canvas,
        style: v1Layout.style,
        tree: v1Layout.tree,
        displayOverride: v1Layout.displayOverride,
      })
      .expect(200);
    expect(noopRes.body.layout.version).toBe(1);
    expect(noopRes.body.layout.versionCount).toBe(1);

    // 3. Concurrent ensure-preview calls coalesce to a single mock preview row
    const [p1, p2] = await Promise.all([
      request(ctx.app).post('/api/layouts/ver-layout/ensure-preview').expect(200),
      request(ctx.app).post('/api/layouts/ver-layout/ensure-preview').expect(200),
    ]);
    expect(p1.body.preview.isMock).toBe(true);
    expect(p1.body.preview.layoutVersion).toBe(1);
    expect(p1.body.preview.trigger).toBe('mock_preview');
    expect(p1.body.preview.mac).toBeNull();
    expect(p2.body.preview.id).toBe(p1.body.preview.id);
    expect(ctx.db.countLayoutDisplayedContent('ver-layout', 1)).toBe(1);

    // Subsequent ensure-preview returns existing without regenerating
    const p3 = await request(ctx.app).post('/api/layouts/ver-layout/ensure-preview').expect(200);
    expect(p3.body.generated).toBe(false);
    expect(p3.body.preview.id).toBe(p1.body.preview.id);

    // GET /api/layouts/:id/preview serves PNG bytes with headers
    const pngRes = await request(ctx.app).get('/api/layouts/ver-layout/preview').expect(200);
    expect(pngRes.headers['content-type']).toContain('image/png');
    expect(pngRes.headers['x-layout-version']).toBe('1');
    expect(pngRes.headers['x-preview-mock']).toBe('1');

    // Mock preview must NOT appear in tag image history
    const tagHistAfterMock = await request(ctx.app).get('/api/tags/AA11223344550001/history').expect(200);
    expect(tagHistAfterMock.body.items).toHaveLength(0);

    // 4. LayoutEditor push-preview (draft push) must NOT record into layout_displayed_content
    await request(ctx.app)
      .post('/api/layouts/push-preview')
      .send({
        mac: 'AA11223344550001',
        layoutId: 'ver-layout',
        tree: v1Layout.tree,
        style: v1Layout.style,
        useMock: true,
      })
      .expect(200);
    expect(uploads).toHaveLength(1);
    expect(ctx.db.countLayoutDisplayedContent('ver-layout', 1)).toBe(1);

    // 5. Real tag push (runLayout) records isMock: false and becomes latestPreview for v1
    await request(ctx.app)
      .put('/api/tags/AA11223344550001/binding')
      .send({ layoutId: 'ver-layout' })
      .expect(200);
    await request(ctx.app).post('/api/layouts/ver-layout/run').send({ force: true }).expect(200);
    expect(uploads).toHaveLength(2);
    const afterRun = await request(ctx.app).get('/api/layouts').expect(200);
    const lAfterRun = afterRun.body.layouts.find((l: { id: string }) => l.id === 'ver-layout');
    expect(lAfterRun.latestPreview.isMock).toBe(false);
    expect(lAfterRun.latestPreview.layoutVersion).toBe(1);
    expect(lAfterRun.latestPreview.mac).toBe('AA11223344550001');
    expect(lAfterRun.latestPreview.tagAlias).toBe('desk-420');
    expect(lAfterRun.currentVersionDisplayedCount).toBe(2);

    // Real push via pushSingleDisplay also records into v1
    await request(ctx.app).post('/api/tags/AA11223344550001/push').send({ force: true }).expect(200);
    expect(ctx.db.countLayoutDisplayedContent('ver-layout', 1)).toBe(3);

    // 6. Interruption trigger & restore record into layout_displayed_content
    await request(ctx.app)
      .post('/api/layouts')
      .send({
        id: 'int-layout',
        name: 'Int Board',
        tree: { id: 't-int', kind: 'tile', pluginId: 'ver-text', tileType: 'text', config: { prefix: 'INT:' } },
      })
      .expect(201);
    await request(ctx.app)
      .post('/api/triggers')
      .send({ id: 'test-int', name: 'Test Int', priority: 10, maxActiveSec: 0 })
      .expect(201);
    await request(ctx.app)
      .put('/api/tags/AA11223344550001/binding')
      .send({
        triggerBindings: [{ triggerId: 'test-int', layoutId: 'int-layout', scheduleMode: 'none' }],
      })
      .expect(200);
    await request(ctx.app).post('/api/triggers/test-int/trigger').send({ source: 'manual' }).expect(200);
    expect(ctx.db.countLayoutDisplayedContent('int-layout', 1)).toBe(1);
    const intHist = await request(ctx.app).get('/api/layouts/int-layout/history').expect(200);
    expect(intHist.body.items[0].trigger).toBe('trigger');
    expect(intHist.body.items[0].isMock).toBe(false);

    await request(ctx.app).delete('/api/triggers/test-int/trigger').expect(200);
    expect(ctx.db.countLayoutDisplayedContent('ver-layout', 1)).toBe(4);
    const verHistAfterRestore = await request(ctx.app).get('/api/layouts/ver-layout/history?version=1').expect(200);
    expect(verHistAfterRestore.body.items[0].trigger).toBe('trigger_clear');

    // 7. Name-only edit increments version to v2 with empty history for v2
    const renameRes = await request(ctx.app)
      .put('/api/layouts/ver-layout')
      .send({ name: 'Versioned Board Renamed' })
      .expect(200);
    expect(renameRes.body.layout.version).toBe(2);
    expect(renameRes.body.layout.versionCount).toBe(2);
    expect(renameRes.body.layout.latestPreview).toBeNull();
    expect(renameRes.body.layout.currentVersionDisplayedCount).toBe(0);
    expect(renameRes.body.layout.displayedContentCount).toBe(4); // v1 history preserved

    // Ensure-preview generates a fresh mock preview for v2
    const v2Preview = await request(ctx.app).post('/api/layouts/ver-layout/ensure-preview').expect(200);
    expect(v2Preview.body.generated).toBe(true);
    expect(v2Preview.body.preview.layoutVersion).toBe(2);
    expect(v2Preview.body.preview.isMock).toBe(true);
    expect(v2Preview.body.layout.displayedContentCount).toBe(5);

    // 8. Tree edit increments version to v3
    const treeEditRes = await request(ctx.app)
      .put('/api/layouts/ver-layout')
      .send({
        tree: { id: 't1', kind: 'tile', pluginId: 'ver-text', tileType: 'text', config: { prefix: 'B:' } },
      })
      .expect(200);
    expect(treeEditRes.body.layout.version).toBe(3);

    // 9. History endpoint supports all versions and ?version= filter
    const allHist = await request(ctx.app).get('/api/layouts/ver-layout/history').expect(200);
    expect(allHist.body.items).toHaveLength(5);
    expect(allHist.body.versions.map((v: { version: number }) => v.version)).toEqual([3, 2, 1]);

    const onlyV2 = await request(ctx.app).get('/api/layouts/ver-layout/history?version=2').expect(200);
    expect(onlyV2.body.items).toHaveLength(1);
    expect(onlyV2.body.items[0].layoutVersion).toBe(2);

    // Invalid version filter / restore validation
    await request(ctx.app).get('/api/layouts/ver-layout/history?version=abc').expect(400);
    await request(ctx.app).post('/api/layouts/ver-layout/versions/99/restore').expect(404);
    await request(ctx.app).post('/api/layouts/ver-layout/versions/0/restore').expect(400);
    await request(ctx.app).get('/api/layouts/missing-id/versions').expect(404);

    // 10. Restore v1 creates v4 non-destructively with restoredFromVersion = 1
    const restoreRes = await request(ctx.app)
      .post('/api/layouts/ver-layout/versions/1/restore')
      .expect(200);
    expect(restoreRes.body.layout.version).toBe(4);
    expect(restoreRes.body.layout.name).toBe('Versioned Board');
    expect(restoreRes.body.layout.tree.config.prefix).toBe('A:');
    expect(restoreRes.body.layout.latestPreview).toBeNull();
    expect(restoreRes.body.layout.displayedContentCount).toBe(5);

    const versionsAfterRestore = await request(ctx.app).get('/api/layouts/ver-layout/versions').expect(200);
    expect(versionsAfterRestore.body.versions).toHaveLength(4);
    expect(versionsAfterRestore.body.versions[0].version).toBe(4);
    expect(versionsAfterRestore.body.versions[0].restoredFromVersion).toBe(1);
    expect(versionsAfterRestore.body.versions[3].displayedCount).toBe(4); // v1 untouched
  }, 15_000);

  it('does not backfill legacy display_image_history rows on upgrade and preserves uploads referenced by older layout versions', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-lv-mig-'));
    tmpDirs.push(tmpDir);

    const mockTags = [makeMockTag('BB11223344550002', 'door-420')];
    const uploads: Array<{ mac: string; bytes: number }> = [];
    const ctx = await createHubApp({
      dataDir: tmpDir,
      apClient: makeMockApClient(mockTags, uploads),
      skipInitialSync: true,
    });
    apps.push(ctx);

    // Insert a legacy display_image_history row directly (simulating pre-versioning push)
    const fakeBlobHash = '0123456789abcdef0123456789abcdef';
    ctx.db.insertImageBlobIgnore({
      payload_hash: fakeBlobHash,
      datatype: 0x31,
      format_label: 'G5',
      payload_bytes: 100,
      raw_bytes: 1000,
      width: 400,
      height: 300,
      color_mode: 'bwr',
      rotate: 0,
      dither: 0,
      invert: 0,
      plugin_id: 'legacy',
      content_hash: 'legacy-hash',
      bin_path: 'images/01/0123456789abcdef0123456789abcdef.bin',
      png_path: 'images/01/0123456789abcdef0123456789abcdef.png',
      created_at: new Date().toISOString(),
    });
    ctx.db.insertDisplayImageHistory({
      mac: 'BB11223344550002',
      layoutId: 'default-weather-420',
      sourceLabel: 'legacy',
      payloadHash: fakeBlobHash,
      contentHash: 'legacy-hash',
      trigger: 'manual',
      lut: 0,
      pushedAt: new Date().toISOString(),
    });

    // Re-open database (runs migrate()) -> must NOT backfill layout_displayed_content
    ctx.shutdown();
    apps.pop();

    const ctx2 = await createHubApp({
      dataDir: tmpDir,
      apClient: makeMockApClient(mockTags, uploads),
      skipInitialSync: true,
    });
    apps.push(ctx2);

    const layoutsRes = await request(ctx2.app).get('/api/layouts').expect(200);
    const defaultLayout = layoutsRes.body.layouts.find((l: { id: string }) => l.id === 'default-weather-420');
    expect(defaultLayout.version).toBe(1);
    expect(defaultLayout.latestPreview).toBeNull();
    expect(defaultLayout.displayedContentCount).toBe(0);

    // Upload image used in v1 of a layout
    const pngBytes = makePngBytes(12, 8, [255, 0, 0]);
    const upRes = await request(ctx2.app)
      .post('/api/uploads/image')
      .set('Content-Type', 'image/png')
      .set('X-File-Name', 'keep-me.png')
      .send(pngBytes)
      .expect(201);
    const imageId = upRes.body.imageId as string;

    await request(ctx2.app)
      .post('/api/layouts')
      .send({
        id: 'img-ver-layout',
        name: 'Image Layout',
        tree: {
          id: 't-img',
          kind: 'tile',
          pluginId: 'predefined-image',
          tileType: 'image',
          config: { imageId, fitMode: 'contain', background: 'white', dither: '0' },
        },
      })
      .expect(201);

    // ensure-preview should use the uploaded image (live) instead of failing
    const imgPrev = await request(ctx2.app).post('/api/layouts/img-ver-layout/ensure-preview').expect(200);
    expect(imgPrev.body.preview.isMock).toBe(true);

    // Edit layout to v2 removing the image tile -> upload must survive because v1 references it!
    await request(ctx2.app)
      .put('/api/layouts/img-ver-layout')
      .send({
        tree: {
          id: 't-txt',
          kind: 'tile',
          pluginId: 'basic-widgets',
          tileType: 'custom-text',
          config: { text: 'NO IMAGE NOW' },
        },
      })
      .expect(200);
    expect(ctx2.uploadStore.getImage(imageId)).not.toBeNull();

    // Deleting the entire layout cascades layout_versions and cleans up the upload file
    await request(ctx2.app).delete('/api/layouts/img-ver-layout').expect(200);
    expect(ctx2.uploadStore.getImage(imageId)).toBeNull();
  }, 15_000);
});
