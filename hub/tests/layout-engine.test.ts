import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeSplitPixelMetrics,
  createEmptyTileNode,
  deleteTileNode,
  findNodePath,
  normalizeSplitRatio,
  solveLayoutGeometry,
  splitRatioFromFirstPx,
  splitRatioFromSecondPx,
  splitTileNode,
  swapSplitChildren,
} from '../shared/layoutTree.js';
import type { LayoutNode } from '../shared/types.js';
import { createHubApp, type HubAppContext } from '../server/app.js';
import { HubDatabase } from '../server/db.js';
import { PluginFetchCache } from '../server/engine/fetchCache.js';
import { renderLayoutToDisplayPayload } from '../server/engine/pipeline.js';
import type { OeplApClient } from '../server/oepl/client.js';
import basicWidgetsPlugin from '../server/plugins/basic-widgets/index.js';
import { resolveEffectiveDataConfig, type EpaperPlugin } from '../server/plugins/sdk.js';
import swissStationboardPlugin from '../server/plugins/swiss-stationboard/index.js';
import swissWeatherPlugin from '../server/plugins/swiss-weather/index.js';

const tmpDirs: string[] = [];
const apps: HubAppContext[] = [];
const dbs: HubDatabase[] = [];

afterEach(() => {
  while (apps.length) apps.pop()!.shutdown();
  while (dbs.length) dbs.pop()!.close();
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function createMockTag(mac: string, alias: string, width = 400, height = 300) {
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
    lqi: 85,
    temperature: 22,
    apHash: '',
    pending: 0,
    lastSeen: 1796300000,
  };
}

describe('Layout Engine, Split Tree, 15s RPC Cache, Global Settings & Partial Fallback', () => {
  it('solves recursive split tree geometry with integer pixels, 4-sided padding, and divider overrides', () => {
    const root0 = createEmptyTileNode('t1');
    const s1 = splitTileNode(root0, 't1', 'column')!;
    expect(s1.root.kind).toBe('split');
    const s2 = splitTileNode(s1.root, s1.newTileId, 'row')!;

    // Cannot delete root single tile
    expect(deleteTileNode(root0, 't1')).toBeNull();

    // Update padding on t1 and style/gap on outer split
    const tree: LayoutNode = {
      ...(s2.root as Extract<LayoutNode, { kind: 'split' }>),
      ratio: 0.2,
      gap: 8,
      dividerStyle: 'dashed',
      dividerThickness: 2,
      dividerColor: 'red',
      first: {
        id: 't1',
        kind: 'tile',
        pluginId: 'basic-widgets',
        tileType: 'custom-text',
        config: { text: 'HEADER' },
        style: { padding: { top: 2, right: 6, bottom: 2, left: 6 }, background: 'black' },
      },
    };

    const geom = solveLayoutGeometry(tree, 400, 300, {
      dividerStyle: 'solid',
    });

    expect(geom.tiles).toHaveLength(3);
    expect(geom.dividers).toHaveLength(2);

    const t1 = geom.tiles.find((t) => t.nodeId === 't1')!;
    expect(t1.x).toBe(0);
    expect(t1.y).toBe(0);
    expect(t1.width).toBe(400);
    expect(t1.innerX).toBe(6);
    expect(t1.innerY).toBe(2);
    expect(t1.innerWidth).toBe(388);
    expect(t1.innerHeight).toBe(t1.height - 4);
    expect(t1.background).toBe('black');

    const outerDiv = geom.dividers.find((d) => d.splitId === s1.newSplitId)!;
    expect(outerDiv.direction).toBe('column');
    expect(outerDiv.gap).toBe(8);
    expect(outerDiv.style).toBe('dashed');
    expect(outerDiv.thickness).toBe(2);
    expect(outerDiv.color).toBe('red');

    // Swap children & delete tile merges cleanly back to sibling
    const swapped = swapSplitChildren(tree, s1.newSplitId);
    expect((swapped as Extract<LayoutNode, { kind: 'split' }>).second.id).toBe('t1');

    const afterDel = deleteTileNode(tree, 't1')!;
    expect(afterDel.kind).toBe('split');
    expect(deleteTileNode(afterDel, s1.newTileId)!.kind).toBe('tile');
  });

  it('round-trips every integer pixel split size cleanly across display spans and gaps', () => {
    expect(normalizeSplitRatio(0.12344)).toBe(0.1234);

    for (const totalSpan of [250, 296, 400, 800, 1600]) {
      for (const gap of [0, 4]) {
        const baseMetrics = computeSplitPixelMetrics(totalSpan, gap, 0.5);
        expect(baseMetrics.firstPx + baseMetrics.secondPx + baseMetrics.gap).toBe(totalSpan);

        for (let px = baseMetrics.minFirstPx; px <= baseMetrics.maxFirstPx; px++) {
          const ratio = splitRatioFromFirstPx(px, baseMetrics.availablePx);
          const tree: LayoutNode = {
            id: 's',
            kind: 'split',
            direction: 'row',
            ratio,
            gap,
            first: createEmptyTileNode('a'),
            second: createEmptyTileNode('b'),
          };
          const geom = solveLayoutGeometry(tree, totalSpan, 100);
          const firstTile = geom.tiles.find((t) => t.nodeId === 'a')!;
          const secondTile = geom.tiles.find((t) => t.nodeId === 'b')!;
          expect(firstTile.width).toBe(px);
          expect(secondTile.width).toBe(baseMetrics.availablePx - px);
        }

        // Verify symmetric second-region pixel conversion
        for (const secondPx of [
          baseMetrics.minSecondPx,
          Math.floor((baseMetrics.minSecondPx + baseMetrics.maxSecondPx) / 2),
          baseMetrics.maxSecondPx,
        ]) {
          const ratio = splitRatioFromSecondPx(secondPx, baseMetrics.availablePx);
          const m = computeSplitPixelMetrics(totalSpan, gap, ratio);
          expect(m.secondPx).toBe(secondPx);
          expect(m.firstPx).toBe(baseMetrics.availablePx - secondPx);
        }

        // Out-of-range pixel values clamp cleanly to [minFirstPx, maxFirstPx]
        const lowRatio = splitRatioFromFirstPx(0, baseMetrics.availablePx);
        const negRatio = splitRatioFromFirstPx(-50, baseMetrics.availablePx);
        const highRatio = splitRatioFromFirstPx(baseMetrics.availablePx, baseMetrics.availablePx);
        expect(computeSplitPixelMetrics(totalSpan, gap, lowRatio).firstPx).toBe(baseMetrics.minFirstPx);
        expect(computeSplitPixelMetrics(totalSpan, gap, negRatio).firstPx).toBe(baseMetrics.minFirstPx);
        expect(computeSplitPixelMetrics(totalSpan, gap, highRatio).firstPx).toBe(baseMetrics.maxFirstPx);
      }
    }
  });

  it('supports mixed dithering across sibling tiles without cross-tile bleed', async () => {
    // Gradient RGBA tile with dither=1 next to crisp solid text tile with dither=0
    const gradPlugin: EpaperPlugin = {
      id: 'grad-test',
      name: 'Gradient Test',
      version: '1.0.0',
      description: 'Gradient for dither test',
      globalConfigSchema: [],
      dataConfigSchema: [],
      async fetchData() {
        return { data: {}, contentHash: 'grad-v1' };
      },
      tiles: [
        {
          id: 'grad',
          name: 'Gradient',
          description: 'Gradient',
          configSchema: [],
          recommendedDither: 1,
          render(_data, rect) {
            const pixels = new Uint8Array(rect.width * rect.height * 4);
            for (let y = 0; y < rect.height; y++) {
              for (let x = 0; x < rect.width; x++) {
                const off = (y * rect.width + x) * 4;
                const v = Math.round((x / Math.max(1, rect.width - 1)) * 255);
                pixels[off] = v;
                pixels[off + 1] = v;
                pixels[off + 2] = v;
                pixels[off + 3] = 255;
              }
            }
            return { kind: 'rgba', width: rect.width, height: rect.height, pixels, recommendedDither: 1 };
          },
        },
      ],
    };

    const tree: LayoutNode = {
      id: 'split-mix',
      kind: 'split',
      direction: 'row',
      ratio: 0.5,
      gap: 5,
      dividerStyle: 'solid',
      first: {
        id: 'left-grad',
        kind: 'tile',
        pluginId: 'grad-test',
        tileType: 'grad',
        config: {},
        style: { padding: { top: 0, right: 0, bottom: 0, left: 0 }, background: 'white' },
      },
      second: {
        id: 'right-text',
        kind: 'tile',
        pluginId: 'basic-widgets',
        tileType: 'custom-text',
        config: { text: 'CRISP', fontSize: '16', align: 'center', valign: 'middle', color: 'auto' },
        style: { padding: { top: 0, right: 0, bottom: 0, left: 0 }, background: 'white' },
      },
    };

    const inputs = new Map([
      [
        'left-grad',
        {
          status: 'ok' as const,
          plugin: gradPlugin,
          tile: gradPlugin.tiles[0],
          globalConfig: {},
          data: {},
        },
      ],
      [
        'right-text',
        {
          status: 'ok' as const,
          plugin: basicWidgetsPlugin,
          tile: basicWidgetsPlugin.tiles[0],
          globalConfig: {},
          data: { nowIso: '2026-12-14T08:00:00Z' },
        },
      ],
    ]);

    const res = await renderLayoutToDisplayPayload({
      tree,
      style: { dividerStyle: 'solid' },
      tileInputs: inputs,
      hw: { width: 200, height: 100, bufRot: 0, bpp: 2, hwColor: 'BWR', capabilities: 8, apLut: 0 },
      opts: { colorMode: 'bwr', rotate: 0, lut: 0, dither: 0, invert: false },
      ctx: { now: new Date('2026-12-14T08:00:00Z'), timezone: 'Europe/Zurich' },
    });

    // Right tile top-row edge pixels must remain clean paper white [247,246,242] (zero diffused black speckles from left tile)
    const rightRect = res.tileRects.find((r) => r.nodeId === 'right-text')!;
    let topEdgeBlackCount = 0;
    for (let x = rightRect.x; x < rightRect.x + rightRect.width; x++) {
      const off = (0 * res.logicalWidth + x) * 4;
      if (res.previewRgba[off] < 100) topEdgeBlackCount++;
    }
    expect(topEdgeBlackCount).toBe(0);
    expect(res.pngBuffer[0]).toBe(137);
  });

  it('deduplicates identical RPCs system-wide across layouts within 15 seconds and invalidates on settings change', async () => {
    let fakeNowMs = 1_000_000;
    const cache = new PluginFetchCache(15_000, () => fakeNowMs);
    let calls = 0;

    // 1. Concurrent single-flight dedup
    const [r1, r2] = await Promise.all([
      cache.getOrFetch('p1', { postalCode: '800100', apiBaseUrl: 'https://a' }, async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 10));
        return { data: { temp: 12 }, contentHash: 'h1' };
      }),
      cache.getOrFetch('p1', { apiBaseUrl: 'https://a', postalCode: '800100' }, async () => {
        calls++;
        return { data: { temp: 12 }, contentHash: 'h1' };
      }),
    ]);
    expect(calls).toBe(1);
    expect(r1.result.data).toEqual({ temp: 12 });
    expect(r2.fromCache).toBe(true);

    // 2. Sequential hit at +10s
    fakeNowMs += 10_000;
    const r3 = await cache.getOrFetch('p1', { postalCode: '800100', apiBaseUrl: 'https://a' }, async () => {
      calls++;
      return { data: { temp: 15 }, contentHash: 'h2' };
    });
    expect(calls).toBe(1);
    expect(r3.fromCache).toBe(true);

    // 3. Expires after 15s
    fakeNowMs += 6_000;
    const r4 = await cache.getOrFetch('p1', { postalCode: '800100', apiBaseUrl: 'https://a' }, async () => {
      calls++;
      return { data: { temp: 18 }, contentHash: 'h3' };
    });
    expect(calls).toBe(2);
    expect(r4.fromCache).toBe(false);
    expect(r4.result.data).toEqual({ temp: 18 });

    // 4. Rejections are NOT cached
    await expect(
      cache.getOrFetch('p1', { postalCode: '999999' }, async () => {
        calls++;
        throw new Error('upstream 500');
      })
    ).rejects.toThrow('upstream 500');
    expect(calls).toBe(3);

    await cache.getOrFetch('p1', { postalCode: '999999' }, async () => {
      calls++;
      return { data: { ok: true }, contentHash: 'h4' };
    });
    expect(calls).toBe(4);

    // 5. Invalidate plugin clears cache
    cache.invalidatePlugin('p1');
    await cache.getOrFetch('p1', { postalCode: '800100', apiBaseUrl: 'https://a' }, async () => {
      calls++;
      return { data: { temp: 20 }, contentHash: 'h5' };
    });
    expect(calls).toBe(5);
  });

  it('resolves plugin global settings (apiBaseUrl global-only, postalCode/stationId overridable) and deduplicates across two layouts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-global-'));
    tmpDirs.push(tmpDir);

    let clockMs = 5_000_000;
    let fetchCount = 0;

    const mockApClient = {
      fetchApStats: async () => ({ alias: 'AP', hw: 'ESP32', online: true, channel: 11, tags: 0, pending: 0 }),
      fetchAllTags: async () => [],
      uploadRaw: async () => 'Ok',
    } as unknown as OeplApClient;

    const ctx = await createHubApp({
      dataDir: tmpDir,
      apClient: mockApClient,
      skipInitialSync: true,
      fetchCacheTtlMs: 15_000,
      nowFn: () => clockMs,
    });
    apps.push(ctx);

    // Verify global-only apiKey/apiUrl cannot be overridden by tile config
    const effStation = resolveEffectiveDataConfig(
      swissStationboardPlugin,
      { apiUrl: 'https://global.ojp.example', apiKey: 'secret-token', stationId: '8503000' },
      { apiUrl: 'https://malicious-tile.example', apiKey: 'evil-token', stationId: '' }
    );
    expect(effStation.apiUrl).toBe('https://global.ojp.example');
    expect(effStation.apiKey).toBe('secret-token');
    expect(effStation.stationId).toBe('8503000');

    const effWeatherOverride = resolveEffectiveDataConfig(
      swissWeatherPlugin,
      { postalCode: '800100' },
      { postalCode: '300000' }
    );
    expect(effWeatherOverride.postalCode).toBe('300000');

    // Verify stationName is absent from swiss-stationboard schemas
    expect(swissStationboardPlugin.globalConfigSchema.some((f) => f.key === 'stationName')).toBe(false);
    expect(swissStationboardPlugin.dataConfigSchema.some((f) => f.key === 'stationName')).toBe(false);

    // Register RPC-counting test plugin and run across 2 different layouts
    const rpcPlugin: EpaperPlugin<{ apiBaseUrl: string; feedId: string }, { val: string }> = {
      id: 'rpc-shared',
      name: 'RPC Shared',
      version: '1.0.0',
      description: 'Test global+override RPC dedup',
      globalConfigSchema: [
        { key: 'apiBaseUrl', label: 'API Base', type: 'string', default: 'https://api.one' },
        { key: 'feedId', label: 'Default Feed', type: 'string', default: 'feed-a' },
      ],
      dataConfigSchema: [
        { key: 'feedId', label: 'Feed Override', type: 'string', default: '' },
      ],
      async fetchData(cfg) {
        fetchCount++;
        return {
          data: { val: `${cfg.apiBaseUrl}|${cfg.feedId}` },
          contentHash: `${cfg.apiBaseUrl}|${cfg.feedId}`,
          summary: cfg.feedId,
        };
      },
      tiles: [
        {
          id: 'show',
          name: 'Show',
          description: 'Show',
          configSchema: [],
          render(data, rect) {
            return {
              kind: 'svg',
              svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}"><rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/><text x="4" y="20" font-size="12" fill="#000000">${data.val}</text></svg>`,
            };
          },
        },
      ],
    };
    ctx.registry.register(rpcPlugin);

    // Layout A uses blank feedId (inherits 'feed-a'), Layout B explicitly specifies 'feed-a' -> SAME effective config -> deduped!
    await request(ctx.app)
      .post('/api/layouts')
      .send({
        id: 'l-a',
        name: 'Layout A',
        tree: { id: 'ta', kind: 'tile', pluginId: 'rpc-shared', tileType: 'show', config: { feedId: '' } },
        schedule: { mode: 'daily_times', times: ['06:00'] },
      })
      .expect(201);

    await request(ctx.app)
      .post('/api/layouts')
      .send({
        id: 'l-b',
        name: 'Layout B',
        tree: { id: 'tb', kind: 'tile', pluginId: 'rpc-shared', tileType: 'show', config: { feedId: 'feed-a' } },
        schedule: { mode: 'daily_times', times: ['06:00'] },
      })
      .expect(201);

    await request(ctx.app).post('/api/layouts/l-a/run').send({}).expect(200);
    await request(ctx.app).post('/api/layouts/l-b/run').send({}).expect(200);
    expect(fetchCount).toBe(1);

    // Updating plugin global settings immediately invalidates cache!
    await request(ctx.app)
      .put('/api/plugins/rpc-shared/settings')
      .send({ config: { apiBaseUrl: 'https://api.two', feedId: 'feed-a' } })
      .expect(200);

    await request(ctx.app).post('/api/layouts/l-a/run').send({}).expect(200);
    expect(fetchCount).toBe(2);
  });

  it('falls back to per-tile cached data on partial failure and renders error placeholder when uncached', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-fallback-'));
    tmpDirs.push(tmpDir);

    const mockTags = [createMockTag('AA00000000000001', 'tag-420', 400, 300)];
    const uploads: Uint8Array[] = [];

    const mockApClient = {
      fetchApStats: async () => ({ alias: 'AP', hw: 'ESP32', online: true, channel: 11, tags: 1, pending: 0 }),
      fetchAllTags: async () => mockTags,
      uploadRaw: async (_mac: string, payload: Uint8Array) => {
        uploads.push(new Uint8Array(payload));
        return 'Ok';
      },
    } as unknown as OeplApClient;

    let failFlaky = false;
    const flakyPlugin: EpaperPlugin<Record<string, unknown>, { msg: string }> = {
      id: 'flaky-test',
      name: 'Flaky',
      version: '1.0.0',
      description: 'Flaky',
      globalConfigSchema: [],
      dataConfigSchema: [],
      async fetchData() {
        if (failFlaky) throw new Error('Network timeout');
        return { data: { msg: 'LIVE_OK' }, contentHash: 'ok-1', summary: 'LIVE_OK' };
      },
      tiles: [
        {
          id: 'box',
          name: 'Box',
          description: 'Box',
          configSchema: [],
          render(data, rect) {
            return {
              kind: 'svg',
              svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}"><rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/><text x="10" y="30" font-size="14" fill="#000000">${data.msg}</text></svg>`,
            };
          },
        },
      ],
    };

    const healthyPlugin: EpaperPlugin<Record<string, unknown>, { ok: string }> = {
      id: 'healthy-test',
      name: 'Healthy',
      version: '1.0.0',
      description: 'Healthy',
      globalConfigSchema: [],
      dataConfigSchema: [],
      async fetchData() {
        return { data: { ok: 'GOOD' }, contentHash: 'good-1', summary: 'GOOD' };
      },
      tiles: [
        {
          id: 'box',
          name: 'Box',
          description: 'Box',
          configSchema: [],
          render(data, rect) {
            return {
              kind: 'svg',
              svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}"><rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/><text x="10" y="30" font-size="14" fill="#000000">${data.ok}</text></svg>`,
            };
          },
        },
      ],
    };

    const ctx = await createHubApp({ dataDir: tmpDir, apClient: mockApClient, skipInitialSync: true, fetchCacheTtlMs: 0 });
    apps.push(ctx);
    ctx.registry.register(flakyPlugin);
    ctx.registry.register(healthyPlugin);

    await request(ctx.app).post('/api/tags/sync').expect(200);

    const layoutRes = await request(ctx.app)
      .post('/api/layouts')
      .send({
        id: 'partial-layout',
        name: 'Partial Test',
        tree: {
          id: 'root',
          kind: 'split',
          direction: 'row',
          ratio: 0.5,
          first: { id: 't-flaky', kind: 'tile', pluginId: 'flaky-test', tileType: 'box', config: {} },
          second: { id: 't-healthy', kind: 'tile', pluginId: 'healthy-test', tileType: 'box', config: {} },
        },
        schedule: { mode: 'daily_times', times: ['06:00'] },
      })
      .expect(201);
    const lid = layoutRes.body.layout.id;

    await request(ctx.app).put('/api/tags/AA00000000000001/binding').send({ layoutId: lid }).expect(200);

    // Run 1 succeeds -> populates tile_cache_json
    const run1 = await request(ctx.app).post(`/api/layouts/${lid}/run`).send({}).expect(200);
    expect(run1.body.status).toBe('ok');
    expect(uploads).toHaveLength(1);

    // Run 2: flaky fails -> reuses cached LIVE_OK, status = 'partial', summary mentions cached warning
    failFlaky = true;
    const run2 = await request(ctx.app).post(`/api/layouts/${lid}/run`).send({ force: true }).expect(200);
    expect(run2.body.status).toBe('partial');
    expect(run2.body.summary).toContain('using cached data');
    expect(uploads).toHaveLength(2);

    // Run 3: Uncached layout where flaky fails on first run -> renders local error placeholder in left tile, healthy in right
    const uncachedRes = await request(ctx.app)
      .post('/api/layouts')
      .send({
        id: 'uncached-layout',
        name: 'Uncached Fail',
        tree: {
          id: 'root2',
          kind: 'split',
          direction: 'row',
          ratio: 0.5,
          first: { id: 't-flaky2', kind: 'tile', pluginId: 'flaky-test', tileType: 'box', config: {} },
          second: { id: 't-healthy2', kind: 'tile', pluginId: 'healthy-test', tileType: 'box', config: {} },
        },
        schedule: { mode: 'daily_times', times: ['06:00'] },
      })
      .expect(201);

    const previewErr = await request(ctx.app)
      .post('/api/layouts/preview')
      .send({
        layoutId: uncachedRes.body.layout.id,
        tree: uncachedRes.body.layout.tree,
        canvas: { width: 400, height: 300, colorMode: 'bwr' },
      })
      .expect(200);
    expect(previewErr.body.tileStatuses['t-flaky2'].status).toBe('error');
    expect(previewErr.body.tileStatuses['t-healthy2'].status).toBe('ok');
    expect(previewErr.body.pngDataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });

  it('start-clean database drops legacy plugin_instances while preserving access_points and settings', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-clean-'));
    tmpDirs.push(tmpDir);

    const legacyDb = new DatabaseSync(path.join(tmpDir, 'epaper-hub.db'));
    legacyDb.exec(`
      CREATE TABLE access_points (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT NOT NULL,
        ui_url TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO access_points VALUES ('ap-keep', 'Keep AP', 'http://192.168.1.50', '', 1, 0, '2026-01-01', '2026-01-01');
      CREATE TABLE plugin_instances (id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, name TEXT NOT NULL);
      INSERT INTO plugin_instances VALUES ('old-1', 'swiss-weather', 'Old Instance');
    `);
    legacyDb.close();

    const db = new HubDatabase(tmpDir);
    dbs.push(db);

    expect(db.getAccessPoint('ap-keep')?.name).toBe('Keep AP');
    expect(db.listLayoutRows()).toHaveLength(7);
    expect(db.listLayoutRows()[0].id).toBe('default-weather-420');
    const oldTable = db.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='plugin_instances'")
      .get();
    expect(oldTable).toBeUndefined();
  });

  it('renders basic-widgets (custom-text, date, refresh-time) with background contrast and proper contentHash granularity', async () => {
    const fixedNow = new Date('2026-12-14T08:30:00.000Z');
    const customTile = basicWidgetsPlugin.tiles.find((t) => t.id === 'custom-text')!;
    const dateTile = basicWidgetsPlugin.tiles.find((t) => t.id === 'date')!;
    const timeTile = basicWidgetsPlugin.tiles.find((t) => t.id === 'refresh-time')!;

    const out1 = customTile.render(
      { nowIso: fixedNow.toISOString() },
      { width: 180, height: 40, colorMode: 'bwr', background: 'black' },
      { text: 'Line 1\\nLine 2', fontSize: '12', bold: true, align: 'center', valign: 'middle', color: 'auto' },
      { now: fixedNow, timezone: 'Europe/Zurich' }
    );
    expect(out1.kind === 'svg' && out1.svg).toContain('fill="#000000"');
    expect(out1.kind === 'svg' && out1.svg).toContain('fill="#FFFFFF"');

    // custom-text hash ignores clock changes; date ignores minute changes; refresh-time also excludes wall-clock changes!
    const hText1 = customTile.computeContentHash!({ nowIso: fixedNow.toISOString() }, { text: 'Hi' }, { now: fixedNow, timezone: 'Europe/Zurich' });
    const laterSameDay = new Date('2026-12-14T15:45:00.000Z');
    const hText2 = customTile.computeContentHash!({ nowIso: laterSameDay.toISOString() }, { text: 'Hi' }, { now: laterSameDay, timezone: 'Europe/Zurich' });
    expect(hText1).toBe(hText2);
    expect(out1.hitBoxes?.length).toBe(1);
    expect(out1.hitBoxes?.[0].fieldKey).toBe('textFont');

    const hDate1 = dateTile.computeContentHash!({ nowIso: fixedNow.toISOString() }, { format: 'short', locale: 'zh-CN' }, { now: fixedNow, timezone: 'Europe/Zurich' });
    const hDate2 = dateTile.computeContentHash!({ nowIso: laterSameDay.toISOString() }, { format: 'short', locale: 'zh-CN' }, { now: laterSameDay, timezone: 'Europe/Zurich' });
    expect(hDate1).toBe(hDate2);

    const hTime1 = timeTile.computeContentHash!({ nowIso: fixedNow.toISOString() }, { format: 'HH:mm' }, { now: fixedNow, timezone: 'Europe/Zurich' });
    const hTime2 = timeTile.computeContentHash!({ nowIso: laterSameDay.toISOString() }, { format: 'HH:mm' }, { now: laterSameDay, timezone: 'Europe/Zurich' });
    expect(hTime1).toBe(hTime2);

    // End-to-end verification: layout with refresh-time skips update when underlying sensor data is unchanged,
    // and updates when underlying sensor data changes.
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-clock-skip-'));
    tmpDirs.push(tmpDir);
    const mockTags = [createMockTag('AA00000000000099', 'clock-test', 400, 300)];
    let sensorVal = 'TEMP_20';
    let pushCount = 0;
    const mockApClient = {
      fetchApStats: async () => ({ alias: 'AP', hw: 'ESP32', online: true, channel: 11, tags: 1, pending: 0 }),
      fetchAllTags: async () => mockTags,
      uploadRaw: async () => {
        pushCount++;
        return 'Ok';
      },
    } as unknown as OeplApClient;
    const ctx = await createHubApp({ dataDir: tmpDir, apClient: mockApClient, skipInitialSync: true, fetchCacheTtlMs: 0 });
    apps.push(ctx);
    ctx.registry.register({
      id: 'sensor-test',
      name: 'Sensor',
      version: '1.0.0',
      description: 'Sensor',
      globalConfigSchema: [],
      dataConfigSchema: [],
      async fetchData() {
        return { data: { val: sensorVal }, contentHash: sensorVal, summary: sensorVal };
      },
      tiles: [
        {
          id: 'val',
          name: 'Val',
          description: 'Val',
          configSchema: [],
          render(data, rect) {
            return {
              kind: 'svg',
              svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}"><rect width="${rect.width}" height="${rect.height}" fill="#FFF"/><text x="10" y="30" font-size="16" fill="#000">${(data as { val: string }).val}</text></svg>`,
            };
          },
        },
      ],
    });
    await request(ctx.app).post('/api/tags/sync').expect(200);
    await request(ctx.app)
      .post('/api/layouts')
      .send({
        id: 'clock-plus-data',
        name: 'Clock + Sensor',
        tree: {
          id: 'sp1',
          kind: 'split',
          direction: 'column',
          ratio: 0.2,
          first: { id: 'tc', kind: 'tile', pluginId: 'basic-widgets', tileType: 'refresh-time', config: {} },
          second: { id: 'ts', kind: 'tile', pluginId: 'sensor-test', tileType: 'val', config: {} },
        },
      })
      .expect(201);
    await request(ctx.app).put('/api/tags/AA00000000000099/binding').send({ layoutId: 'clock-plus-data' }).expect(200);

    const runA = await ctx.runner.runTagMain('AA00000000000099', 'schedule', false);
    expect(runA.status).toBe('ok');
    expect(pushCount).toBe(1);

    // Sensor unchanged -> skipped even though refresh-time re-fetched at a later wall clock moment
    const runB = await ctx.runner.runTagMain('AA00000000000099', 'schedule', false);
    expect(runB.status).toBe('unchanged');
    expect(pushCount).toBe(1);

    // Sensor changed -> pushed with updated timestamp
    sensorVal = 'TEMP_22';
    const runC = await ctx.runner.runTagMain('AA00000000000099', 'schedule', false);
    expect(runC.status).toBe('ok');
    expect(pushCount).toBe(2);
  });

  it('finds node paths for breadcrumb navigation and renders all 7 seeded default layouts with mocks', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-7defaults-'));
    tmpDirs.push(tmpDir);
    const mockAp = {
      fetchApStats: async () => ({ alias: 'AP', hw: 'ESP32-S3', online: true, channel: 27, tags: 0, pending: 0 }),
      fetchAllTags: async () => [],
      uploadRaw: async () => 'Ok',
    } as unknown as OeplApClient;

    const ctx = await createHubApp({ dataDir: tmpDir, apClient: mockAp, skipInitialSync: true });
    apps.push(ctx);

    const layouts = ctx.db.listLayoutRows().map((r) => ctx.db.toLayoutDto(r));
    expect(layouts).toHaveLength(7);
    expect(layouts.map((l) => l.id)).toEqual([
      'default-weather-420',
      'default-weather-train-420',
      'default-weather-266',
      'default-weather-train-266',
      'default-weather-750',
      'default-weather-train-750',
      'default-dashboard-750',
    ]);

    const first = layouts[0];
    const deepTileId = 'tile-982d23dc';
    const pathNodes = findNodePath(first.tree, deepTileId);
    expect(pathNodes).toBeTruthy();
    expect(pathNodes![0].id).toBe(first.tree.id);
    expect(pathNodes![pathNodes!.length - 1].id).toBe(deepTileId);
    expect(findNodePath(first.tree, 'does-not-exist')).toBeNull();

    for (const l of layouts) {
      const ensured = await ctx.runner.ensureLayoutPreview(l.id);
      expect(ensured.preview.isMock).toBe(true);
      expect(ensured.preview.layoutVersion).toBe(1);
    }
  }, 20_000);
});
