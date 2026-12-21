import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

function createMockTag(mac: string, alias: string, pullIntervalSec = 300) {
  return {
    mac,
    alias,
    hwType: 0x63,
    typeName: 'TLSR 4.2"',
    width: 400,
    height: 300,
    hwColor: 'BWR',
    bpp: 2,
    bufRot: 0,
    capabilities: 8,
    apRotate: 0,
    apLut: 0,
    apInvert: false,
    pullIntervalSec,
    effectivePullSec: pullIntervalSec || 40,
    batteryMv: 3300,
    rssi: -70,
    lqi: 85,
    temperature: 22,
    apHash: '',
    pending: 0,
    lastSeen: 1796300000,
  };
}

function makeTextPlugin(id: string, getText: () => string): EpaperPlugin {
  return {
    id,
    name: id,
    version: '1.0.0',
    description: 'Test plugin',
    globalConfigSchema: [],
    dataConfigSchema: [],
    async fetchData() {
      const t = getText();
      return { data: { text: t }, contentHash: t, summary: t };
    },
    tiles: [
      {
        id: 'text',
        name: 'Text',
        description: 'Text',
        configSchema: [],
        render(data, rect) {
          const d = data as { text: string };
          return {
            kind: 'svg',
            svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}">
              <rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/>
              <text x="20" y="60" font-size="24" fill="#000000">${d.text}</text>
            </svg>`,
            recommendedDither: 0,
          };
        },
      },
    ],
  };
}

describe('Triggers & Field-by-Field Layered Config', () => {
  it('merges config-only trigger without redrawing, inherits check-in under higher-priority layout trigger, and cleanly reverts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-trig-'));
    tmpDirs.push(tmpDir);

    const mockTags = [createMockTag('AA00000000000001', 'living-room', 300)];
    const uploads: Array<{ mac: string; lut: number }> = [];
    const intervalCalls: Array<{ mac: string; sec: number }> = [];

    const mockApClient = {
      fetchApStats: async () => ({
        alias: 'MOCK-AP',
        hw: 'ESP32-S3',
        online: true,
        channel: 27,
        tags: mockTags.length,
        pending: 0,
      }),
      fetchAllTags: async () => mockTags,
      uploadRaw: async (mac: string, _payload: Uint8Array, opts: { lut?: number }) => {
        uploads.push({ mac, lut: opts?.lut ?? 0 });
        return 'Ok';
      },
      saveTagConfig: async (mac: string, cfg: { pullIntervalSec?: number }) => {
        const sec = cfg.pullIntervalSec ?? 0;
        intervalCalls.push({ mac, sec });
        mockTags[0].pullIntervalSec = sec;
        return 'Ok';
      },
    } as unknown as OeplApClient;

    const ctx = await createHubApp({
      dataDir: tmpDir,
      apClient: mockApClient,
      skipInitialSync: true,
      fetchCacheTtlMs: 0,
      haOptions: { enableAutoConnect: false },
    });
    apps.push(ctx);

    ctx.registry.register(makeTextPlugin('t-main', () => 'MAIN_SCREEN'));
    ctx.registry.register(makeTextPlugin('t-alert', () => 'DOORBELL_ALERT'));
    await ctx.runner.syncFromAp();

    // Legacy /api/interruptions route must be gone (clean break)
    await request(ctx.app).get('/api/interruptions').expect(404);

    await request(ctx.app)
      .post('/api/layouts')
      .send({
        id: 'main-layout',
        name: 'Main Layout',
        tree: { id: 'm1', kind: 'tile', pluginId: 't-main', tileType: 'text', config: {} },
      })
      .expect(201);

    await request(ctx.app)
      .post('/api/layouts')
      .send({
        id: 'alert-layout',
        name: 'Alert Layout',
        tree: { id: 'a1', kind: 'tile', pluginId: 't-alert', tileType: 'text', config: {} },
      })
      .expect(201);

    // Low-priority config-only trigger ("Someone Home" -> check-in 40s, inherit layout)
    await request(ctx.app)
      .post('/api/triggers')
      .send({ id: 'someone-home', name: 'Someone Home', priority: 5, maxActiveSec: 0 })
      .expect(201);

    // High-priority layout trigger ("Doorbell" -> alert-layout + LUT 4, inherit check-in)
    await request(ctx.app)
      .post('/api/triggers')
      .send({ id: 'doorbell', name: 'Doorbell', priority: 50, maxActiveSec: 300 })
      .expect(201);

    // Bind tag with base layout + base 300s check-in + both layered triggers
    await request(ctx.app)
      .put('/api/tags/AA00000000000001/binding')
      .send({
        layoutId: 'main-layout',
        lut: 1,
        checkinIntervalSec: 300,
        triggerBindings: [
          {
            triggerId: 'someone-home',
            layoutId: null, // inherit!
            scheduleMode: 'inherit',
            colorMode: 'inherit',
            checkinIntervalSec: 40,
          },
          {
            triggerId: 'doorbell',
            layoutId: 'alert-layout',
            scheduleMode: 'none',
            colorMode: 'inherit',
            lut: 4,
            checkinIntervalSec: null, // inherit!
          },
        ],
      })
      .expect(200);

    // Initial push of main layout
    await request(ctx.app).post('/api/tags/AA00000000000001/push').send({ force: true }).expect(200);
    expect(uploads).toHaveLength(1);
    expect(uploads[0].lut).toBe(1);
    intervalCalls.length = 0;

    // 1. Activate "Someone Home" -> MUST set check-in to 40s with ZERO image uploads!
    const shRes = await request(ctx.app)
      .post('/api/triggers/someone-home/trigger')
      .send({ source: 'ha', reason: 'Presence detected' })
      .expect(200);
    expect(shRes.body.runResult.details[0].action).toBe('skipped');
    expect(shRes.body.runResult.details[0].reason).toBe('config_only_unchanged');
    expect(uploads).toHaveLength(1);
    expect(intervalCalls).toEqual([{ mac: 'AA00000000000001', sec: 40 }]);

    // Verify manual push still works while config-only trigger is active
    const tagCheck1 = await request(ctx.app).get('/api/tags').expect(200);
    expect(tagCheck1.body.tags[0].effectiveConfig.layoutId).toBe('main-layout');
    expect(tagCheck1.body.tags[0].effectiveConfig.checkinIntervalSec).toBe(40);
    expect(tagCheck1.body.tags[0].activeTriggers).toHaveLength(1);

    // 2. Activate "Doorbell" -> pushes alert-layout with LUT 4, while STILL keeping check-in = 40s!
    intervalCalls.length = 0;
    const dbRes = await request(ctx.app)
      .post('/api/triggers/doorbell/trigger')
      .send({ source: 'api', reason: 'Button pressed' })
      .expect(200);
    expect(dbRes.body.runResult.details[0].action).toBe('pushed');
    expect(uploads).toHaveLength(2);
    expect(uploads[1].lut).toBe(4);
    expect(intervalCalls).toHaveLength(0); // already 40s!

    const tagCheck2 = await request(ctx.app).get('/api/tags').expect(200);
    expect(tagCheck2.body.tags[0].effectiveConfig.layoutId).toBe('alert-layout');
    expect(tagCheck2.body.tags[0].effectiveConfig.lut).toBe(4);
    expect(tagCheck2.body.tags[0].effectiveConfig.checkinIntervalSec).toBe(40);

    // 3. Clear "Doorbell" -> restores main-layout (LUT 1), keeps check-in = 40s!
    await request(ctx.app).delete('/api/triggers/doorbell/trigger').expect(200);
    expect(uploads).toHaveLength(3);
    expect(uploads[2].lut).toBe(1);
    expect(intervalCalls).toHaveLength(0);

    // 4. Clear "Someone Home" -> reverts check-in to 300s with ZERO image uploads!
    const shClr = await request(ctx.app).delete('/api/triggers/someone-home/trigger').expect(200);
    expect(shClr.body.restoredTags[0].action).toBe('skipped');
    expect(shClr.body.restoredTags[0].reason).toBe('config_only_unchanged');
    expect(uploads).toHaveLength(3);
    expect(intervalCalls).toEqual([{ mac: 'AA00000000000001', sec: 300 }]);
  });

  it('migrates legacy interruptions and interruption_bindings_json tables seamlessly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-mig-'));
    tmpDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'epaper-hub.db');

    // Create legacy SQLite schema before opening HubApp
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec(`
      CREATE TABLE layouts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        canvas_json TEXT NOT NULL,
        style_json TEXT NOT NULL,
        tree_json TEXT NOT NULL,
        display_override_json TEXT NOT NULL DEFAULT '{}',
        tile_cache_json TEXT NOT NULL DEFAULT '{}',
        last_run_at TEXT,
        last_content_hash TEXT,
        last_summary TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE interruptions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        priority INTEGER NOT NULL DEFAULT 10,
        max_active_sec INTEGER NOT NULL DEFAULT 900,
        active INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'api',
        reason TEXT,
        activated_at TEXT,
        expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE display_bindings (
        mac TEXT PRIMARY KEY,
        layout_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        schedule_json TEXT NOT NULL DEFAULT '{}',
        interruption_bindings_json TEXT NOT NULL DEFAULT '[]',
        color_mode TEXT NOT NULL DEFAULT 'inherit',
        rotate INTEGER NOT NULL DEFAULT 0,
        lut INTEGER NOT NULL DEFAULT 1,
        dither INTEGER NOT NULL DEFAULT 0,
        invert INTEGER NOT NULL DEFAULT 0,
        checkin_interval_sec INTEGER NOT NULL DEFAULT -1,
        pinned_ap_id TEXT,
        last_pushed_ap_id TEXT,
        settings_hash TEXT,
        last_pushed_content_hash TEXT,
        last_pushed_bitmap_hash TEXT,
        last_pushed_at TEXT,
        last_push_bytes INTEGER,
        last_push_format TEXT,
        last_push_error TEXT,
        updated_at TEXT NOT NULL
      );
      INSERT INTO layouts (id, name, version, canvas_json, style_json, tree_json, created_at, updated_at)
        VALUES ('leg-layout', 'Legacy Alert', 1, '{}', '{}', '{"id":"n1","kind":"tile","pluginId":null,"tileType":null,"config":{}}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      INSERT INTO interruptions (id, name, description, priority, max_active_sec, active, source, created_at, updated_at)
        VALUES ('leg-int', 'Legacy Doorbell', 'migrated', 25, 600, 0, 'api', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      INSERT INTO display_bindings (mac, layout_id, enabled, schedule_json, interruption_bindings_json, updated_at)
        VALUES ('AA00000000000099', 'leg-layout', 1, '{}', '[{"interruptionId":"leg-int","layoutId":"leg-layout","refreshSchedule":null,"colorMode":"bwr","rotate":1,"lut":4,"dither":0,"invert":false,"checkinIntervalSec":20}]', '2026-01-01T00:00:00Z');
    `);
    rawDb.close();

    const ctx = await createHubApp({
      dataDir: tmpDir,
      skipInitialSync: true,
      haOptions: { enableAutoConnect: false },
    });
    apps.push(ctx);

    const triggers = ctx.db.listTriggerRows();
    expect(triggers.map((t) => t.id)).toEqual(['leg-int']);
    expect(triggers[0].priority).toBe(25);

    const binding = ctx.db.getBindingRow('AA00000000000099')!;
    const parsed = ctx.db.parseTriggerBindings(binding.trigger_bindings_json);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].triggerId).toBe('leg-int');
    expect(parsed[0].layoutId).toBe('leg-layout');
    expect(parsed[0].scheduleMode).toBe('none');
    expect(parsed[0].checkinIntervalSec).toBe(20);
    expect(parsed[0].lut).toBe(4);
  });

  it('expires active triggers automatically via tickTriggers', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-exp-'));
    tmpDirs.push(tmpDir);

    const mockTags = [createMockTag('AA00000000000001', 'tag-1', 300)];
    const mockApClient = {
      fetchApStats: async () => ({
        alias: 'MOCK-AP',
        hw: 'ESP32-S3',
        online: true,
        channel: 27,
        tags: 1,
        pending: 0,
      }),
      fetchAllTags: async () => mockTags,
      uploadRaw: async () => 'Ok',
      saveTagConfig: async () => 'Ok',
    } as unknown as OeplApClient;

    const ctx = await createHubApp({
      dataDir: tmpDir,
      apClient: mockApClient,
      skipInitialSync: true,
      haOptions: { enableAutoConnect: false },
    });
    apps.push(ctx);

    await request(ctx.app)
      .post('/api/triggers')
      .send({ id: 'temp-fast', name: 'Temp Fast', priority: 15, maxActiveSec: 60 })
      .expect(201);

    await request(ctx.app).post('/api/triggers/temp-fast/trigger').send({ source: 'api' }).expect(200);
    expect(ctx.db.getTriggerRow('temp-fast')!.active).toBe(1);

    await ctx.runner.tickTriggers(Date.now() + 120_000);
    expect(ctx.db.getTriggerRow('temp-fast')!.active).toBe(0);
  });
});
