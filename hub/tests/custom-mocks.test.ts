import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createHubApp, type HubAppContext } from '../server/app.js';
import type { OeplApClient } from '../server/oepl/client.js';

describe('Save Live Data as Mock Data (Persistent Custom Mock Scenarios)', () => {
  const apps: HubAppContext[] = [];
  const tmpDirs: string[] = [];

  afterEach(() => {
    while (apps.length > 0) {
      apps.pop()!.shutdown();
    }
    while (tmpDirs.length > 0) {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    }
  });

  async function makeTestApp(haFetchImpl?: typeof fetch) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-mocks-'));
    tmpDirs.push(tmpDir);
    const mockApClient = {
      fetchApStats: async () => ({
        alias: 'Mock AP',
        hw: 'ESP32-S3',
        online: true,
        channel: 11,
        tags: 0,
        pending: 0,
        epoch: 1700000000,
      }),
      fetchAllTags: async () => [],
      uploadRaw: async () => 'Ok',
    } as unknown as OeplApClient;

    const ctx = await createHubApp({
      dataDir: tmpDir,
      apClient: mockApClient,
      skipInitialSync: true,
      haOptions: {
        enableAutoConnect: false,
        fetchImpl: haFetchImpl,
      },
    });
    apps.push(ctx);
    return ctx;
  }

  it('captures live tile data, saves/overwrites/deletes custom mocks, replays in Preview Studio & Layout Editor, and scrubs secrets', async () => {
    let haCalls = 0;
    const haFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/services/todo/get_items')) {
        haCalls++;
        return new Response(
          JSON.stringify({
            service_response: {
              'todo.shopping_list': {
                items: [
                  { uid: 'live-1', summary: `Live Apples #${haCalls}`, status: 'needs_action', due: '2026-12-22' },
                  { uid: 'live-2', summary: 'Live Oat Milk', status: 'needs_action' },
                ],
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/states')) {
        return new Response(
          JSON.stringify([
            {
              entity_id: 'sensor.temp',
              state: '21.5',
              attributes: {
                friendly_name: 'Room Temp',
                unit_of_measurement: '°C',
                access_token: 'LEAKY_TOKEN_123',
                entity_picture: '/api/camera_proxy/cam?token=SECRET_PIC',
              },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200 });
    };

    const ctx = await makeTestApp(haFetch);

    // Configure HA & Tasks plugin settings (including a secret caldavPassword to test secret scrubbing)
    await request(ctx.app)
      .put('/api/plugins/home-assistant/settings')
      .send({ config: { baseUrl: 'http://ha.local:8123', accessToken: 'ha-secret-token' } })
      .expect(200);

    await request(ctx.app)
      .put('/api/plugins/tasks/settings')
      .send({
        config: {
          provider: 'ha-todo',
          haEntityId: 'todo.shopping_list',
          caldavPassword: 'should-never-be-saved',
        },
      })
      .expect(200);

    // 1. Live tile preview returns liveCaptureId
    const livePreview = await request(ctx.app)
      .post('/api/preview/tile')
      .send({
        pluginId: 'tasks',
        tileType: 'task-list',
        scenarioId: 'live',
        width: 240,
        height: 200,
        colorMode: 'bwr',
        config: {},
      })
      .expect(200);

    expect(livePreview.body.liveCaptureId).toBeTruthy();
    expect(livePreview.body.summary).toContain('2 open');
    expect(haCalls).toBe(1);

    // 2. Save captured live data as a named custom mock
    const savedRes = await request(ctx.app)
      .post('/api/plugins/tasks/mocks')
      .send({
        label: 'Real Shopping Snapshot',
        captureId: livePreview.body.liveCaptureId,
      })
      .expect(201);

    const savedId: string = savedRes.body.scenario.id;
    expect(savedId).toMatch(/^custom:[a-f0-9]+$/);
    expect(savedRes.body.scenario.isCustom).toBe(true);
    expect(
      savedRes.body.plugin.mockScenarios.some(
        (m: { id: string; isCustom?: boolean }) => m.id === savedId && m.isCustom
      )
    ).toBe(true);

    // Verify secrets were scrubbed from source_config_json in SQLite
    const dbRow = ctx.db.getPluginCustomMock('tasks', savedId)!;
    expect(dbRow).toBeTruthy();
    expect(dbRow.source_config_json).not.toContain('should-never-be-saved');
    const savedData = JSON.parse(dbRow.data_json);
    expect(savedData.isMock).toBe(true);
    expect(savedData.referenceDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(savedData.items[0].title).toBe('Live Apples #1');

    // 3. Updating global plugin settings preserves custom mocks in returned PluginMeta
    const afterSettings = await request(ctx.app)
      .put('/api/plugins/tasks/settings')
      .send({ config: { provider: 'ha-todo', haEntityId: 'todo.shopping_list' } })
      .expect(200);
    expect(
      afterSettings.body.plugin.mockScenarios.some((m: { id: string }) => m.id === savedId)
    ).toBe(true);

    // 4. Replay saved custom mock in Preview Studio WITHOUT hitting HA upstream
    const mockTilePreview = await request(ctx.app)
      .post('/api/preview/tile')
      .send({
        pluginId: 'tasks',
        tileType: 'task-list',
        scenarioId: savedId,
        width: 240,
        height: 200,
        colorMode: 'bwr',
        config: {},
      })
      .expect(200);
    expect(mockTilePreview.body.scenarioId).toBe(savedId);
    expect(mockTilePreview.body.liveCaptureId).toBeUndefined();
    expect(haCalls).toBe(1);

    // 5. Replay saved custom mock in Layout Editor preview WITHOUT hitting HA upstream
    const layoutPreview = await request(ctx.app)
      .post('/api/layouts/preview')
      .send({
        canvas: { width: 400, height: 300, colorMode: 'bwr' },
        useMock: true,
        scenarioMap: { tasks: savedId },
        tree: {
          id: 't1',
          kind: 'tile',
          pluginId: 'tasks',
          tileType: 'task-list',
          config: {},
        },
      })
      .expect(200);
    expect(layoutPreview.body.tileStatuses.t1.status).toBe('ok');
    expect(haCalls).toBe(1);

    // 6. Overwrite saved mock in place
    const overwriteRes = await request(ctx.app)
      .post('/api/plugins/tasks/mocks')
      .send({
        label: 'Renamed Shopping Snapshot',
        captureId: livePreview.body.liveCaptureId,
        overwriteId: savedId,
      })
      .expect(200);
    expect(overwriteRes.body.scenario.id).toBe(savedId);
    expect(overwriteRes.body.scenario.label).toBe('Renamed Shopping Snapshot');

    // 7. Delete saved mock, then ensure Layout Editor useMock with stale deleted ID falls back to built-in mock (NOT live!)
    await request(ctx.app)
      .delete(`/api/plugins/tasks/mocks/${encodeURIComponent(savedId)}`)
      .expect(200);

    const afterDeleteLayout = await request(ctx.app)
      .post('/api/layouts/preview')
      .send({
        canvas: { width: 400, height: 300, colorMode: 'bwr' },
        useMock: true,
        scenarioMap: { tasks: savedId },
        tree: {
          id: 't1',
          kind: 'tile',
          pluginId: 'tasks',
          tileType: 'task-list',
          config: {},
        },
      })
      .expect(200);
    expect(afterDeleteLayout.body.tileStatuses.t1.status).toBe('ok');
    expect(haCalls).toBe(1); // Never fell through to live upstream!

    // 8. Verify home-assistant prepareMockSnapshot strips access_token and entity_picture
    const haPreview = await request(ctx.app)
      .post('/api/preview/tile')
      .send({
        pluginId: 'home-assistant',
        tileType: 'sensor-metric',
        scenarioId: 'live',
        width: 200,
        height: 140,
        colorMode: 'bwr',
        config: { entityId: 'sensor.temp' },
      })
      .expect(200);
    const haSaved = await request(ctx.app)
      .post('/api/plugins/home-assistant/mocks')
      .send({ label: 'HA Snapshot', captureId: haPreview.body.liveCaptureId })
      .expect(201);
    const haRow = ctx.db.getPluginCustomMock('home-assistant', haSaved.body.scenario.id)!;
    expect(haRow.data_json).not.toContain('LEAKY_TOKEN_123');
    expect(haRow.data_json).not.toContain('SECRET_PIC');
    expect(haRow.data_json).toContain('Room Temp');

    // 9. Verify predefined-image rejects custom mock saving
    const pluginsRes = await request(ctx.app).get('/api/plugins').expect(200);
    const imgPlugin = pluginsRes.body.plugins.find((p: { id: string }) => p.id === 'predefined-image');
    expect(imgPlugin.allowCustomMocks).toBe(false);
    await request(ctx.app)
      .post('/api/plugins/predefined-image/mocks')
      .send({ label: 'Nope' })
      .expect(400);
  }, 20_000);
});
