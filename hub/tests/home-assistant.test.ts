import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createHubApp, type HubAppContext } from '../server/app.js';
import { renderSingleTilePreview } from '../server/engine/pipeline.js';
import { evaluateHaRule } from '../server/ha/rules.js';
import type { HaEntityState, HaWebSocketLike } from '../server/ha/types.js';
import type { OeplApClient } from '../server/oepl/client.js';
import homeAssistantPlugin from '../server/plugins/home-assistant/index.js';
import { buildHaMockEntities } from '../server/plugins/home-assistant/mocks.js';
import {
  extractHaLiveWatchRulesFromTile,
  shouldTriggerHaLivePush,
} from '../server/plugins/home-assistant/tiles.js';

const tmpDirs: string[] = [];
const apps: HubAppContext[] = [];

afterEach(() => {
  while (apps.length) apps.pop()!.shutdown();
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

class MockHaWebSocket implements HaWebSocketLike {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  private listeners = new Map<string, Array<(ev: { data?: unknown }) => void>>();

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    this.readyState = 3;
  }
  addEventListener(type: string, listener: (ev: { data?: unknown }) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  emitMessage(payload: Record<string, unknown>): void {
    const raw = JSON.stringify(payload);
    for (const fn of this.listeners.get('message') ?? []) {
      fn({ data: raw });
    }
  }
}

async function waitFor(pred: () => boolean, timeoutMs = 2500): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for condition');
}

describe('Home Assistant Plugin, Rules, WebSocket & Live Auto-Push', () => {
  it('evaluates HA rule operators, attributes, match all/any, and unavailable entities', () => {
    const states: Record<string, HaEntityState> = {
      'sensor.co2': { entity_id: 'sensor.co2', state: '1250', attributes: { friendly_name: 'CO2' } },
      'sensor.temp': { entity_id: 'sensor.temp', state: '22.0', attributes: { room: 'Living Room' } },
      'sensor.bad': { entity_id: 'sensor.bad', state: 'unavailable', attributes: {} },
      'binary_sensor.home': { entity_id: 'binary_sensor.home', state: 'on', attributes: {} },
    };
    const get = (id: string) => states[id];

    expect(
      evaluateHaRule(
        { enabled: true, match: 'all', conditions: [{ entityId: 'sensor.co2', operator: 'gt', value: '1000' }] },
        get
      ).matched
    ).toBe(true);

    expect(
      evaluateHaRule(
        { enabled: true, match: 'all', conditions: [{ entityId: 'sensor.temp', operator: 'eq', value: '22' }] },
        get
      ).matched
    ).toBe(true);

    expect(
      evaluateHaRule(
        {
          enabled: true,
          match: 'all',
          conditions: [{ entityId: 'sensor.temp', attribute: 'room', operator: 'contains', value: 'living' }],
        },
        get
      ).matched
    ).toBe(true);

    expect(
      evaluateHaRule(
        { enabled: true, match: 'all', conditions: [{ entityId: 'sensor.co2', operator: 'in', value: '1000,1250,1500' }] },
        get
      ).matched
    ).toBe(true);

    expect(
      evaluateHaRule(
        { enabled: true, match: 'all', conditions: [{ entityId: 'sensor.bad', operator: 'gt', value: '0' }] },
        get
      ).matched
    ).toBe(false);

    expect(
      evaluateHaRule(
        {
          enabled: true,
          match: 'any',
          conditions: [
            { entityId: 'sensor.missing', operator: 'eq', value: 'on' },
            { entityId: 'binary_sensor.home', operator: 'eq', value: 'on' },
          ],
        },
        get
      ).matched
    ).toBe(true);
  });

  it('renders all 3 HA tiles across sizes in BW/BWR with isolated contentHash', async () => {
    const normal = { entities: buildHaMockEntities('normal'), isMock: true };
    const alert = { entities: buildHaMockEntities('alert'), isMock: true };

    for (const tile of homeAssistantPlugin.tiles) {
      for (const [w, h] of [
        [140, 80],
        [240, 150],
        [400, 220],
      ]) {
        for (const colorMode of ['bwr', 'bw'] as const) {
          const out = await renderSingleTilePreview({
            plugin: homeAssistantPlugin,
            tile,
            globalConfig: {},
            tileConfig: {},
            data: alert,
            width: w,
            height: h,
            colorMode,
            background: 'white',
            ctx: { now: new Date('2026-12-21T09:00:00Z'), timezone: 'Europe/Zurich' },
          });
          expect(out.pngBuffer.length).toBeGreaterThan(50);
          expect(out.quant.payloadBytes).toBeGreaterThan(0);
        }
      }
    }

    // contentHash for sensor-metric watching living_room_temperature must NOT change when unrelated entity changes
    const metricTile = homeAssistantPlugin.tiles.find((t) => t.id === 'sensor-metric')!;
    const mutated = {
      entities: {
        ...normal.entities,
        'sensor.solar_power': { ...normal.entities['sensor.solar_power'], state: '9999' },
      },
    };
    const h1 = metricTile.computeContentHash!(
      normal,
      { entityId: 'sensor.living_room_temperature', decimals: '1' },
      { now: new Date(), timezone: 'Europe/Zurich' }
    );
    const h2 = metricTile.computeContentHash!(
      mutated,
      { entityId: 'sensor.living_room_temperature', decimals: '1' },
      { now: new Date(), timezone: 'Europe/Zurich' }
    );
    expect(h1).toBe(h2);
  }, 20_000);

  it('connects via mock WebSocket, serves /api/ha/entities, auto-fires/clears Triggers, and debounces live push only for opted-in tags', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-ha-'));
    tmpDirs.push(tmpDir);

    let mockWs: MockHaWebSocket | null = null;
    const uploads: Array<{ mac: string }> = [];
    const intervalCalls: Array<{ mac: string; sec: number }> = [];

    const mockTags = [
      {
        mac: 'AA00000000000001',
        alias: 'live-tag',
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
        pullIntervalSec: 300,
        effectivePullSec: 300,
        batteryMv: 3300,
        rssi: -70,
        lqi: 85,
        temperature: 22,
        apHash: '',
        pending: 0,
        lastSeen: 1796300000,
      },
      {
        mac: 'AA00000000000002',
        alias: 'scheduled-only-tag',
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
        pullIntervalSec: 300,
        effectivePullSec: 300,
        batteryMv: 3300,
        rssi: -70,
        lqi: 85,
        temperature: 22,
        apHash: '',
        pending: 0,
        lastSeen: 1796300000,
      },
    ];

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
      uploadRaw: async (mac: string) => {
        uploads.push({ mac });
        return 'Ok';
      },
      saveTagConfig: async (mac: string, cfg: { pullIntervalSec?: number }) => {
        intervalCalls.push({ mac, sec: cfg.pullIntervalSec ?? 0 });
        const t = mockTags.find((x) => x.mac === mac);
        if (t) t.pullIntervalSec = cfg.pullIntervalSec ?? 0;
        return 'Ok';
      },
    } as unknown as OeplApClient;

    const mockFetch = (async (url: string) => {
      if (url.endsWith('/api/config')) {
        return new Response(JSON.stringify({ version: '2026.12.0', location_name: 'Home' }), { status: 200 });
      }
      if (url.endsWith('/api/states')) {
        return new Response(JSON.stringify(Object.values(buildHaMockEntities('normal'))), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const ctx = await createHubApp({
      dataDir: tmpDir,
      apClient: mockApClient,
      skipInitialSync: true,
      fetchCacheTtlMs: 0,
      haOptions: {
        wsFactory: () => {
          mockWs = new MockHaWebSocket();
          return mockWs;
        },
        fetchImpl: mockFetch,
        coalesceMs: 40,
      },
    });
    apps.push(ctx);
    await ctx.runner.syncFromAp();

    // Configure HA plugin settings & test REST endpoint
    await request(ctx.app)
      .put('/api/plugins/home-assistant/settings')
      .send({ config: { baseUrl: 'http://ha.local:8123', accessToken: 'tok-123', defaultLiveCooldownSec: 5 } })
      .expect(200);

    const testRes = await request(ctx.app).post('/api/ha/test').send({}).expect(200);
    expect(testRes.body.ok).toBe(true);
    expect(testRes.body.haVersion).toBe('2026.12.0');

    // Ensure mockWs was created cleanly once before handshake
    ctx.haService.reconnect();
    expect(mockWs).not.toBeNull();
    mockWs!.emitMessage({ type: 'auth_required', ha_version: '2026.12.0' });
    expect(mockWs!.sent[0]).toEqual({ type: 'auth', access_token: 'tok-123' });

    mockWs!.emitMessage({ type: 'auth_ok', ha_version: '2026.12.0' });
    const getStatesMsg = mockWs!.sent.find((m) => m.type === 'get_states');
    expect(getStatesMsg).toBeDefined();

    mockWs!.emitMessage({
      type: 'result',
      id: getStatesMsg!.id,
      success: true,
      result: Object.values(buildHaMockEntities('normal')),
    });

    const entRes = await request(ctx.app).get('/api/ha/entities?q=temp').expect(200);
    expect(entRes.body.connected).toBe(true);
    expect(entRes.body.entities[0].entityId).toBe('sensor.living_room_temperature');

    // Unified plugin lookup endpoint serves Home Assistant entities with live badge
    const lookupRes = await request(ctx.app)
      .post('/api/plugins/home-assistant/lookup')
      .send({ fieldKey: 'entityId', query: 'temp' })
      .expect(200);
    expect(lookupRes.body.items[0]).toMatchObject({
      value: 'sensor.living_room_temperature',
      subtitle: 'sensor.living_room_temperature',
    });
    expect(lookupRes.body.items[0].badge).toBeTruthy();

    // Create layout with HA sensor-metric
    await request(ctx.app)
      .post('/api/layouts')
      .send({
        id: 'ha-temp',
        name: 'HA Temp',
        tree: {
          id: 't1',
          kind: 'tile',
          pluginId: 'home-assistant',
          tileType: 'sensor-metric',
          config: { entityId: 'sensor.living_room_temperature', decimals: '1' },
        },
      })
      .expect(201);

    // Saving layout auto-records HA entity into unified recentPlaces with cached friendly name
    const haRecents = await request(ctx.app)
      .get('/api/plugins/home-assistant/recents?fieldKey=entityId')
      .expect(200);
    expect(haRecents.body.items[0]).toMatchObject({
      value: 'sensor.living_room_temperature',
      label: lookupRes.body.items[0].label,
    });

    // Create HA auto-trigger: when binary_sensor.someone_home == 'on', set check-in = 40s
    await request(ctx.app)
      .post('/api/triggers')
      .send({
        id: 'ha-home',
        name: 'HA Someone Home',
        priority: 10,
        maxActiveSec: 0,
        haRule: {
          enabled: true,
          match: 'all',
          conditions: [{ entityId: 'binary_sensor.someone_home', operator: 'eq', value: 'on' }],
          forSeconds: 0,
          clearForSeconds: 0,
        },
      })
      .expect(201);

    // Bind tag-1 with livePushEnabled=true + HA trigger, tag-2 with livePushEnabled=false
    await request(ctx.app)
      .put('/api/tags/AA00000000000001/binding')
      .send({
        layoutId: 'ha-temp',
        livePushEnabled: true,
        livePushCooldownSec: 5,
        triggerBindings: [
          { triggerId: 'ha-home', layoutId: null, scheduleMode: 'inherit', colorMode: 'inherit', checkinIntervalSec: 40 },
        ],
      })
      .expect(200);

    await request(ctx.app)
      .put('/api/tags/AA00000000000002/binding')
      .send({ layoutId: 'ha-temp', livePushEnabled: false })
      .expect(200);

    // Wait for HA trigger activation (since someone_home is already 'on')
    await waitFor(() => ctx.db.getTriggerRow('ha-home')?.active === 1);
    await waitFor(() => intervalCalls.some((c) => c.mac === 'AA00000000000001' && c.sec === 40));

    // Emit temperature state_changed -> ONLY tag-1 (opted in) should live-push!
    uploads.length = 0;
    mockWs!.emitMessage({
      type: 'event',
      event: {
        event_type: 'state_changed',
        data: {
          entity_id: 'sensor.living_room_temperature',
          new_state: {
            entity_id: 'sensor.living_room_temperature',
            state: '25.5',
            attributes: { friendly_name: 'Living Room Temp', unit_of_measurement: '°C' },
          },
        },
      },
    });

    await waitFor(() => uploads.length === 1);
    expect(uploads[0].mac).toBe('AA00000000000001');

    // Emit someone_home -> off -> auto-clears trigger and restores check-in to 300s
    mockWs!.emitMessage({
      type: 'event',
      event: {
        event_type: 'state_changed',
        data: {
          entity_id: 'binary_sensor.someone_home',
          new_state: { entity_id: 'binary_sensor.someone_home', state: 'off', attributes: {} },
        },
      },
    });
    await waitFor(() => ctx.db.getTriggerRow('ha-home')?.active === 0);

    // Verify forSeconds hold timer delays activation until condition holds continuously
    await request(ctx.app)
      .post('/api/triggers')
      .send({
        id: 'ha-leak-hold',
        name: 'HA Leak Hold',
        priority: 30,
        maxActiveSec: 0,
        haRule: {
          enabled: true,
          match: 'all',
          conditions: [{ entityId: 'binary_sensor.water_leak', operator: 'eq', value: 'on' }],
          forSeconds: 1,
          clearForSeconds: 0,
        },
      })
      .expect(201);

    mockWs!.emitMessage({
      type: 'event',
      event: {
        event_type: 'state_changed',
        data: {
          entity_id: 'binary_sensor.water_leak',
          new_state: { entity_id: 'binary_sensor.water_leak', state: 'on', attributes: {} },
        },
      },
    });
    expect(ctx.db.getTriggerRow('ha-leak-hold')?.active).toBe(0);
    await waitFor(() => ctx.db.getTriggerRow('ha-leak-hold')?.active === 1, 2500);
  });

  it('enforces decimal-aware and threshold-gated Live Auto-Push and falls back to live HA data for unmocked entities', async () => {
    // 1. Decimal-aware unit check (no threshold configured): 98.15 -> 98.49 stays "98", 98.60 becomes "99"
    const dec0Rule = { entityId: 'sensor.battery', kind: 'numeric' as const, decimals: '0' as const };
    expect(shouldTriggerHaLivePush(dec0Rule, '98.15', '98.49')).toBe(false);
    expect(shouldTriggerHaLivePush(dec0Rule, '98.15', '98.60')).toBe(true);

    // 2. Min change threshold compared to displayed value: threshold=1.0
    const threshRule = {
      entityId: 'sensor.temp',
      kind: 'numeric' as const,
      decimals: '1' as const,
      highThreshold: '25',
      minChangeThreshold: 1.0,
    };
    expect(shouldTriggerHaLivePush(threshRule, '21.0', '21.8')).toBe(false);
    expect(shouldTriggerHaLivePush(threshRule, '21.0', '22.0')).toBe(false); // delta === 1.0 (not larger than 1.0)
    expect(shouldTriggerHaLivePush(threshRule, '21.0', '22.1')).toBe(true);  // delta 1.1 > 1.0
    // Crossing alert threshold triggers immediately even if delta <= minChangeThreshold
    expect(shouldTriggerHaLivePush(threshRule, '24.8', '25.1')).toBe(true);

    // 3. End-to-end WebSocket decimal/threshold gating + mock fallback to live HA entities
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-ha-thresh-'));
    tmpDirs.push(tmpDir);

    let mockWs: MockHaWebSocket | null = null;
    const uploads: Array<{ mac: string }> = [];
    const mockTags = [
      {
        mac: 'CC:DD:EE:00:00:01',
        alias: 'BatteryTag',
        hwType: 1,
        typeName: '4.2" BWR',
        width: 400,
        height: 300,
        hwColor: 'BWR',
        bpp: 2,
        bufRot: 0,
        capabilities: 0x04,
        apRotate: 0,
        apLut: 1,
        apInvert: false,
        pullIntervalSec: 0,
        effectivePullSec: 40,
        batteryMv: 3000,
        rssi: -50,
        lqi: 90,
        temperature: 21,
        apHash: '',
        pending: 0,
        lastSeen: 1796300000,
      },
    ];
    const liveEntities = [
      ...Object.values(buildHaMockEntities('normal')),
      {
        entity_id: 'sensor.custom_battery_soc',
        state: '98.15',
        attributes: { friendly_name: 'Custom Battery', unit_of_measurement: '%' },
      },
    ];

    const mockApClient = {
      fetchApStats: async () => ({ alias: 'AP', hw: 'ESP32', online: true, channel: 11, tags: 1, pending: 0 }),
      fetchAllTags: async () => mockTags,
      uploadRaw: async (mac: string) => {
        uploads.push({ mac });
        return 'Ok';
      },
    } as unknown as OeplApClient;

    const mockFetch = (async (url: string) => {
      if (url.endsWith('/api/states')) {
        return new Response(JSON.stringify(liveEntities), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const ctx = await createHubApp({
      dataDir: tmpDir,
      apClient: mockApClient,
      skipInitialSync: true,
      fetchCacheTtlMs: 0,
      haOptions: {
        wsFactory: () => {
          mockWs = new MockHaWebSocket();
          return mockWs;
        },
        fetchImpl: mockFetch,
        coalesceMs: 30,
      },
    });
    apps.push(ctx);
    await ctx.runner.syncFromAp();

    await request(ctx.app)
      .put('/api/plugins/home-assistant/settings')
      .send({ config: { baseUrl: 'http://ha.local:8123', accessToken: 'tok-live', defaultLiveCooldownSec: 5 } })
      .expect(200);

    // Connect mock WS and populate live states
    ctx.haService.reconnect();
    mockWs!.emitMessage({ type: 'auth_required', ha_version: '2026.12.0' });
    mockWs!.emitMessage({ type: 'auth_ok', ha_version: '2026.12.0' });
    const getStatesMsg = mockWs!.sent.find((m) => m.type === 'get_states');
    mockWs!.emitMessage({ type: 'result', id: getStatesMsg!.id, success: true, result: liveEntities });

    // Create layout watching sensor.custom_battery_soc with decimals='0' and livePushThreshold='1'
    const layoutRes = await request(ctx.app)
      .post('/api/layouts')
      .send({
        name: 'Battery Live Layout',
        canvas: { width: 400, height: 300, colorMode: 'bwr' },
        tree: {
          id: 't1',
          kind: 'tile',
          pluginId: 'home-assistant',
          tileType: 'sensor-metric',
          config: {
            entityId: 'sensor.custom_battery_soc',
            decimals: '0',
            livePush: true,
            livePushThreshold: '1',
          },
        },
      })
      .expect(201);

    await request(ctx.app)
      .put('/api/tags/CC:DD:EE:00:00:01/binding')
      .send({ layoutId: layoutRes.body.layout.id, enabled: true, livePushCooldownSec: 5 })
      .expect(200);

    // Sub-decimal jitter (98.15 -> 98.40) and small change (98 -> 99, delta=1 not > 1) must NOT push
    mockWs!.emitMessage({
      type: 'event',
      event: {
        event_type: 'state_changed',
        data: {
          entity_id: 'sensor.custom_battery_soc',
          new_state: { entity_id: 'sensor.custom_battery_soc', state: '98.40', attributes: { unit_of_measurement: '%' } },
        },
      },
    });
    mockWs!.emitMessage({
      type: 'event',
      event: {
        event_type: 'state_changed',
        data: {
          entity_id: 'sensor.custom_battery_soc',
          new_state: { entity_id: 'sensor.custom_battery_soc', state: '99.10', attributes: { unit_of_measurement: '%' } },
        },
      },
    });
    await new Promise((r) => setTimeout(r, 120));
    expect(uploads).toHaveLength(0);

    // Change larger than threshold (98 -> 100, delta=2 > 1) MUST trigger live push!
    mockWs!.emitMessage({
      type: 'event',
      event: {
        event_type: 'state_changed',
        data: {
          entity_id: 'sensor.custom_battery_soc',
          new_state: { entity_id: 'sensor.custom_battery_soc', state: '100.10', attributes: { unit_of_measurement: '%' } },
        },
      },
    });
    await waitFor(() => uploads.length === 1, 2000);

    // Previewing an unmocked entity in 'normal' mock scenario automatically uses its live HA state!
    const mockPreview = await request(ctx.app)
      .post('/api/preview/tile')
      .send({
        pluginId: 'home-assistant',
        tileType: 'sensor-metric',
        scenarioId: 'normal',
        width: 200,
        height: 140,
        colorMode: 'bwr',
        config: { entityId: 'sensor.custom_battery_soc', decimals: '0' },
      })
      .expect(200);
    // Verify the live fallback rendered cleanly (non-unavailable; contentHash reflects live state 100)
    const fallbackOut = await homeAssistantPlugin.mergeLiveFallbackForMock!(
      { entities: buildHaMockEntities('normal'), isMock: true },
      {},
      { timezone: 'Europe/Zurich', getHaStates: (o) => ctx.haService.getStatesSnapshot(o) }
    );
    expect(fallbackOut.entities['sensor.custom_battery_soc']?.state).toBe('100.10');
    expect(fallbackOut.entities['sensor.living_room_temperature']?.state).toBe('22.4'); // built-in mock preserved
    expect(mockPreview.body.pngDataUrl).toMatch(/^data:image\/png;base64,/);
  }, 20_000);

  it('uses per-row significant change thresholds exclusively for sensor-list and omits tile-level livePushThreshold', () => {
    const sensorListTile = homeAssistantPlugin.tiles.find((t) => t.id === 'sensor-list');
    expect(sensorListTile).toBeDefined();
    const keys = sensorListTile!.configSchema.map((f) => f.key);
    expect(keys).toContain('livePush');
    expect(keys).not.toContain('livePushThreshold');

    const rules = extractHaLiveWatchRulesFromTile('sensor-list', {
      livePush: true,
      livePushThreshold: '5',
      rows: [
        { entityId: 'sensor.a', decimals: '1', livePushThreshold: '0.5' },
        { entityId: 'sensor.b', decimals: '0' },
      ],
    });
    expect(rules).toHaveLength(2);
    expect(rules[0]?.entityId).toBe('sensor.a');
    expect(rules[0]?.minChangeThreshold).toBe(0.5);
    expect(rules[1]?.entityId).toBe('sensor.b');
    expect(rules[1]?.minChangeThreshold).toBeNull();

    // sensor.a enforces its own 0.5 threshold
    expect(shouldTriggerHaLivePush(rules[0]!, '20.0', '20.4')).toBe(false);
    expect(shouldTriggerHaLivePush(rules[0]!, '20.0', '20.5')).toBe(false);
    expect(shouldTriggerHaLivePush(rules[0]!, '20.0', '20.6')).toBe(true);

    // sensor.b ignores stale tile-level livePushThreshold ('5') and triggers on any displayed change
    expect(shouldTriggerHaLivePush(rules[1]!, '20.0', '20.4')).toBe(false);
    expect(shouldTriggerHaLivePush(rules[1]!, '20.0', '21.0')).toBe(true);
  });
});
