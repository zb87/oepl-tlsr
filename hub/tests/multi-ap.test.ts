import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createHubApp, type HubAppContext } from '../server/app.js';
import { HubDatabase, type AccessPointRow } from '../server/db.js';
import type { ApStatsResponse, ApSyncedTag, OeplApClient } from '../server/oepl/client.js';
import type { EpaperPlugin } from '../server/plugins/sdk.js';

const tmpDirs: string[] = [];
const apps: HubAppContext[] = [];
const dbs: HubDatabase[] = [];

afterEach(() => {
  while (apps.length) apps.pop()!.shutdown();
  while (dbs.length) dbs.pop()!.close();
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function makeTag(overrides: Partial<ApSyncedTag> & { mac: string }): ApSyncedTag {
  return {
    alias: overrides.alias ?? overrides.mac,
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
    batteryMv: 3250,
    rssi: -65,
    lqi: 85,
    temperature: 22,
    apHash: '',
    pending: 0,
    lastSeen: 1000,
    ...overrides,
  };
}

function registerFastTestPlugin(ctx: HubAppContext, id = 'fast-multi-ap-test'): void {
  const plugin: EpaperPlugin<Record<string, unknown>, { text: string }> = {
    id,
    name: 'Fast Test Plugin',
    version: '1.0.0',
    description: 'Fast deterministic SVG plugin for multi-AP routing tests',
    globalConfigSchema: [],
    dataConfigSchema: [{ key: 'text', label: 'Text', type: 'string', default: 'HELLO' }],
    async fetchData(cfg) {
      const text = String(cfg.text || 'HELLO');
      return { data: { text }, contentHash: `hash-${text}`, summary: text };
    },
    tiles: [
      {
        id: 'text',
        name: 'Text',
        description: 'Text',
        configSchema: [],
        recommendedDither: 0,
        render(data, rect) {
          return {
            kind: 'svg',
            svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}">
              <rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/>
              <text x="12" y="40" font-size="20" fill="#000000">${data.text}</text>
            </svg>`,
            recommendedDither: 0,
          };
        },
      },
    ],
  };
  ctx.registry.register(plugin);
}

describe('Multi-OEPL AP support', () => {
  it('auto-migrates legacy single-AP settings and pre-existing tag_cache rows on startup', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-legacy-'));
    tmpDirs.push(tmpDir);

    const rawDb = new DatabaseSync(path.join(tmpDir, 'epaper-hub.db'));
    rawDb.exec(`
      CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO app_settings (key, value) VALUES
        ('oepl_ap_url', 'http://192.168.1.140'),
        ('ap_ui_url', 'https://legacy-ap.example.com');
      CREATE TABLE tag_cache (
        mac TEXT PRIMARY KEY,
        alias TEXT NOT NULL DEFAULT '',
        hw_type INTEGER NOT NULL,
        type_name TEXT NOT NULL DEFAULT '',
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        hw_color TEXT NOT NULL DEFAULT 'BWR',
        bpp INTEGER NOT NULL DEFAULT 2,
        buf_rot INTEGER NOT NULL DEFAULT 0,
        capabilities INTEGER NOT NULL DEFAULT 0,
        ap_rotate INTEGER NOT NULL DEFAULT 0,
        ap_lut INTEGER NOT NULL DEFAULT 0,
        ap_invert INTEGER NOT NULL DEFAULT 0,
        battery_mv INTEGER NOT NULL DEFAULT 0,
        rssi INTEGER NOT NULL DEFAULT 0,
        lqi INTEGER NOT NULL DEFAULT 0,
        temperature INTEGER NOT NULL DEFAULT 0,
        ap_hash TEXT NOT NULL DEFAULT '',
        pending INTEGER NOT NULL DEFAULT 0,
        last_seen INTEGER NOT NULL DEFAULT 0,
        synced_at TEXT NOT NULL
      );
      INSERT INTO tag_cache (mac, alias, hw_type, type_name, width, height, last_seen, synced_at)
      VALUES ('AA00000000000011', 'Legacy Tag', 54, 'M3 7.5"', 800, 480, 1750000000, '2026-01-01T00:00:00.000Z');
    `);
    rawDb.close();

    const db = new HubDatabase(tmpDir);
    dbs.push(db);

    const aps = db.listAccessPoints();
    expect(aps).toHaveLength(1);
    expect(aps[0].id).toBe('default');
    expect(aps[0].base_url).toBe('http://192.168.1.140');
    expect(aps[0].ui_url).toBe('https://legacy-ap.example.com');

    // Note: on fresh schema tag_cache has active_ap_id column, legacy raw table didn't;
    // ensure AP rows are created cleanly without crashing.
    expect(db.listLayoutRows()).toHaveLength(7);
  });

  it('supports AP CRUD, duplicate URL rejection, partial outage sync, and deletion cascade', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-ap-crud-'));
    tmpDirs.push(tmpDir);

    const apMocks = new Map<
      string,
      { online: boolean; stats: ApStatsResponse; tags: ApSyncedTag[] }
    >();
    apMocks.set('http://ap1.local', {
      online: true,
      stats: { alias: 'AP-1', hw: 'ESP32-S3', online: true, channel: 11, tags: 1, pending: 0, epoch: 10000 },
      tags: [makeTag({ mac: 'AA00000000000001', alias: 'Shared Tag', lastSeen: 9990, rssi: -75 })],
    });
    apMocks.set('http://ap2.local', {
      online: true,
      stats: { alias: 'AP-2', hw: 'WT32-ETH01', online: true, channel: 27, tags: 2, pending: 1, epoch: 500 },
      tags: [
        makeTag({ mac: 'AA00000000000001', alias: 'Shared Tag', lastSeen: 498, rssi: -55 }),
        makeTag({ mac: 'BB00000000000002', alias: 'AP2 Only Tag', lastSeen: 490, rssi: -60 }),
      ],
    });

    const ctx = await createHubApp({
      dataDir: tmpDir,
      skipInitialSync: true,
      apClientFactory: (ap: AccessPointRow) =>
        ({
          fetchApStats: async () => {
            const m = apMocks.get(ap.base_url);
            if (!m || !m.online) throw new Error('ECONNREFUSED');
            return m.stats;
          },
          fetchAllTags: async () => {
            const m = apMocks.get(ap.base_url);
            if (!m || !m.online) throw new Error('ECONNREFUSED');
            return m.tags;
          },
          uploadRaw: async () => 'Ok',
        }) as unknown as OeplApClient,
    });
    apps.push(ctx);

    const listInit = await request(ctx.app).get('/api/aps').expect(200);
    expect(listInit.body.aps).toHaveLength(1);
    const defaultId = listInit.body.aps[0].id;

    await request(ctx.app)
      .put(`/api/aps/${defaultId}`)
      .send({ name: 'Studio AP', baseUrl: 'http://ap1.local' })
      .expect(200);

    await request(ctx.app)
      .post('/api/aps')
      .send({ name: 'Duplicate', baseUrl: 'http://AP1.local/' })
      .expect(400);

    const createRes = await request(ctx.app)
      .post('/api/aps')
      .send({ name: 'Hallway AP', baseUrl: 'http://ap2.local', uiUrl: 'https://hallway.example.com' })
      .expect(201);
    const ap2Id = createRes.body.ap.id as string;
    expect(createRes.body.ap.online).toBe(true);
    expect(createRes.body.ap.tags).toBe(2);

    const syncRes = await request(ctx.app).post('/api/tags/sync').expect(200);
    expect(syncRes.body.tags).toHaveLength(2);
    const shared = syncRes.body.tags.find((t: { mac: string }) => t.mac === 'AA00000000000001');
    expect(shared.activeApId).toBe(ap2Id);
    expect(shared.apObservations).toHaveLength(2);

    apMocks.get('http://ap2.local')!.online = false;
    await request(ctx.app).post('/api/tags/sync').expect(200);
    const health = await request(ctx.app).get('/api/health').expect(200);
    expect(health.body.apOnline).toBe(true);
    expect(health.body.apsTotal).toBe(2);
    expect(health.body.apsEnabled).toBe(2);
    expect(health.body.apsOnline).toBe(1);

    const tagsDuringOutage = await request(ctx.app).get('/api/tags').expect(200);
    expect(tagsDuringOutage.body.tags).toHaveLength(2);

    await request(ctx.app)
      .put('/api/tags/AA00000000000001/binding')
      .send({ pinnedApId: ap2Id })
      .expect(200);

    await request(ctx.app).delete(`/api/aps/${ap2Id}`).expect(200);

    const afterDelete = await request(ctx.app).get('/api/tags').expect(200);
    expect(afterDelete.body.tags).toHaveLength(1);
    expect(afterDelete.body.tags[0].mac).toBe('AA00000000000001');
    expect(afterDelete.body.tags[0].binding.pinnedApId).toBeNull();
    expect(afterDelete.body.tags[0].activeApId).toBe(defaultId);

    await request(ctx.app).post('/api/aps/test').send({}).expect(400);
    const testFail = await request(ctx.app).post('/api/aps/test').send({ baseUrl: 'not-a-url' }).expect(200);
    expect(testFail.body.ok).toBe(false);
  });

  it('routes by clock-skew-safe check-in age, RSSI tie-break, roaming re-push, manual pin, preview push, and interruptions', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-routing-'));
    tmpDirs.push(tmpDir);

    const uploads: Array<{ apId: string; mac: string; bytes: number }> = [];
    const apState = {
      ap1: {
        epoch: 1700000100,
        t1LastSeen: 1700000000,
        t1Rssi: -50,
        t2LastSeen: 1700000095,
        t2Rssi: -80,
      },
      ap2: {
        epoch: 500,
        t1LastSeen: 495,
        t1Rssi: -75,
        t2LastSeen: 493,
        t2Rssi: -55,
      },
    };

    const ctx = await createHubApp({
      dataDir: tmpDir,
      skipInitialSync: true,
      apClientFactory: (ap: AccessPointRow) => {
        const key = ap.base_url.includes('ap1') ? 'ap1' : 'ap2';
        return {
          fetchApStats: async () => ({
            alias: key.toUpperCase(),
            hw: 'ESP32-S3',
            online: true,
            channel: key === 'ap1' ? 11 : 27,
            tags: 2,
            pending: 0,
            epoch: apState[key].epoch,
          }),
          fetchAllTags: async () => [
            makeTag({
              mac: 'AA00000000000001',
              alias: 'Tag-One',
              lastSeen: apState[key].t1LastSeen,
              rssi: apState[key].t1Rssi,
            }),
            makeTag({
              mac: 'BB00000000000002',
              alias: 'Tag-Two',
              lastSeen: apState[key].t2LastSeen,
              rssi: apState[key].t2Rssi,
            }),
          ],
          uploadRaw: async (mac: string, payload: Uint8Array) => {
            uploads.push({ apId: ap.id, mac, bytes: payload.length });
            return 'Ok';
          },
        } as unknown as OeplApClient;
      },
    });
    apps.push(ctx);
    registerFastTestPlugin(ctx);

    const apsInit = await request(ctx.app).get('/api/aps').expect(200);
    const ap1Id = apsInit.body.aps[0].id as string;
    await request(ctx.app)
      .put(`/api/aps/${ap1Id}`)
      .send({ name: 'AP-1', baseUrl: 'http://ap1.local' })
      .expect(200);
    const ap2Res = await request(ctx.app)
      .post('/api/aps')
      .send({ name: 'AP-2', baseUrl: 'http://ap2.local' })
      .expect(201);
    const ap2Id = ap2Res.body.ap.id as string;

    const sync1 = await request(ctx.app).post('/api/tags/sync').expect(200);
    const tag1 = sync1.body.tags.find((t: { mac: string }) => t.mac === 'AA00000000000001');
    const tag2 = sync1.body.tags.find((t: { mac: string }) => t.mac === 'BB00000000000002');
    expect(tag1.activeApId).toBe(ap2Id);
    expect(tag1.apRouteMode).toBe('auto');
    expect(tag2.activeApId).toBe(ap2Id);

    const filteredAp1 = await request(ctx.app).get(`/api/tags?apId=${ap1Id}`).expect(200);
    expect(filteredAp1.body.tags).toHaveLength(0);
    const filteredAp2 = await request(ctx.app).get(`/api/tags?apId=${ap2Id}`).expect(200);
    expect(filteredAp2.body.tags).toHaveLength(2);

    const layoutRes = await request(ctx.app)
      .post('/api/layouts')
      .send({
        name: 'Fast Layout',
        tree: { id: 't1', kind: 'tile', pluginId: 'fast-multi-ap-test', tileType: 'text', config: { text: 'ROOM' } },
      })
      .expect(201);
    const layoutId = layoutRes.body.layout.id as string;

    const intLayoutRes = await request(ctx.app)
      .post('/api/layouts')
      .send({
        name: 'Multi AP Alert Layout',
        tree: { id: 'ta', kind: 'tile', pluginId: 'fast-multi-ap-test', tileType: 'text', config: { text: 'ALERT' } },
      })
      .expect(201);
    const intLayoutId = intLayoutRes.body.layout.id as string;

    await request(ctx.app)
      .post('/api/triggers')
      .send({ id: 'ap-int', name: 'AP Int', priority: 20 })
      .expect(201);

    await request(ctx.app)
      .put('/api/tags/AA00000000000001/binding')
      .send({
        layoutId,
        triggerBindings: [{ triggerId: 'ap-int', layoutId: intLayoutId, scheduleMode: 'none' }],
      })
      .expect(200);

    const run1 = await request(ctx.app).post(`/api/layouts/${layoutId}/run`).send({ force: false }).expect(200);
    expect(run1.body.details[0].action).toBe('pushed');
    expect(run1.body.details[0].apId).toBe(ap2Id);
    expect(uploads.filter((u) => u.apId === ap2Id)).toHaveLength(1);

    const run2 = await request(ctx.app).post(`/api/layouts/${layoutId}/run`).send({ force: false }).expect(200);
    expect(run2.body.details[0].action).toBe('skipped');
    expect(run2.body.details[0].reason).toBe('data_unchanged');

    apState.ap1.t1LastSeen = apState.ap1.epoch - 2;
    apState.ap2.t1LastSeen = apState.ap2.epoch - 80;

    const run3 = await request(ctx.app).post(`/api/layouts/${layoutId}/run`).send({ force: false }).expect(200);
    expect(run3.body.details[0].action).toBe('pushed');
    expect(run3.body.details[0].apId).toBe(ap1Id);
    expect(uploads.filter((u) => u.apId === ap1Id)).toHaveLength(1);

    const pinRes = await request(ctx.app)
      .put('/api/tags/AA00000000000001/binding')
      .send({ pinnedApId: ap2Id })
      .expect(200);
    expect(pinRes.body.tag.activeApId).toBe(ap2Id);
    expect(pinRes.body.tag.apRouteMode).toBe('pinned');

    const prevPush = await request(ctx.app)
      .post('/api/layouts/push-preview')
      .send({
        mac: 'AA00000000000001',
        tree: { id: 'tp', kind: 'tile', pluginId: 'fast-multi-ap-test', tileType: 'text', config: { text: 'PREVIEW' } },
      })
      .expect(200);
    expect(prevPush.body.apId).toBe(ap2Id);

    const histRes = await request(ctx.app).get('/api/tags/AA00000000000001/history').expect(200);
    expect(histRes.body.items[0].apId).toBe(ap2Id);
    expect(histRes.body.items[0].apName).toBe('AP-2');

    const intAct = await request(ctx.app)
      .post('/api/triggers/ap-int/trigger')
      .send({ source: 'manual', reason: 'test', force: true })
      .expect(200);
    expect(intAct.body.runResult.details[0].apId).toBe(ap2Id);

    const intClear = await request(ctx.app).delete('/api/triggers/ap-int/trigger').expect(200);
    expect(intClear.body.restoredTags[0].apId).toBe(ap2Id);

    await request(ctx.app).put(`/api/aps/${ap2Id}`).send({ enabled: false }).expect(200);
    const errPush = await request(ctx.app).post('/api/tags/AA00000000000001/push').send({ force: true }).expect(400);
    expect(errPush.body.error).toContain('disabled');

    const unpinRes = await request(ctx.app)
      .put('/api/tags/AA00000000000001/binding')
      .send({ pinnedApId: null })
      .expect(200);
    expect(unpinRes.body.tag.activeApId).toBe(ap1Id);
    expect(unpinRes.body.tag.apRouteMode).toBe('auto');
  });
});
