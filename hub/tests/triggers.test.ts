import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

  it('persists trigger binding removal across hub restarts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-trig-rm-'));
    tmpDirs.push(tmpDir);

    const ctx = await createHubApp({
      dataDir: tmpDir,
      skipInitialSync: true,
      haOptions: { enableAutoConnect: false },
    });
    apps.push(ctx);

    const layout = ctx.db.createLayout({
      id: 'trig-rm-layout',
      name: 'Alert Layout',
      tree: { id: 'n1', kind: 'tile', pluginId: null, tileType: null, config: {} },
    });
    const trig = ctx.db.createTrigger({
      id: 'trig-rm',
      name: 'Morning Train',
      priority: 10,
      maxActiveSec: 600,
    });
    ctx.db.upsertTagCache([createMockTag('AA00000000000099', 'Living Room', 300)]);

    const addRes = await request(ctx.app)
      .put('/api/tags/AA00000000000099/binding')
      .send({
        layoutId: layout.id,
        triggerBindings: [
          {
            triggerId: trig.id,
            layoutId: layout.id,
            scheduleMode: 'none',
            schedule: null,
            colorMode: 'inherit',
            rotate: null,
            lut: 4,
            dither: null,
            invert: null,
            checkinIntervalSec: null,
            livePushEnabled: null,
            livePushCooldownSec: null,
          },
        ],
      });
    expect(addRes.status).toBe(200);
    expect(addRes.body.binding.triggerBindings).toHaveLength(1);

    const delRes = await request(ctx.app)
      .put('/api/tags/AA00000000000099/binding')
      .send({ triggerBindings: [] });
    expect(delRes.status).toBe(200);
    expect(delRes.body.binding.triggerBindings).toEqual([]);

    ctx.shutdown();
    apps.pop();

    const reopened = await createHubApp({
      dataDir: tmpDir,
      skipInitialSync: true,
      haOptions: { enableAutoConnect: false },
    });
    apps.push(reopened);

    const bindingAfter = reopened.db.getBindingRow('AA00000000000099')!;
    expect(reopened.db.parseTriggerBindings(bindingAfter.trigger_bindings_json)).toEqual([]);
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
