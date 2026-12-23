import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHubApp, type HubAppContext } from '../server/app.js';
import type { OeplApClient } from '../server/oepl/client.js';
import { clearSwissPlacesMemoryCache } from '../server/plugins/swiss-weather/places.js';

const tmpDirs: string[] = [];
const apps: HubAppContext[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  clearSwissPlacesMemoryCache();
  while (apps.length) apps.pop()!.shutdown();
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('epaper-hub REST API integration', () => {
  it('supports plugin listing & global settings, seeded layout, tag binding, single-tile preview, draft layout preview/push, and image history', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-api-'));
    tmpDirs.push(tmpDir);

    const mockTags = [
      {
        mac: 'AA11223344556677',
        alias: '420-1',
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
        batteryMv: 3300,
        rssi: -70,
        lqi: 85,
        temperature: 23,
        apHash: '',
        pending: 0,
        lastSeen: 1796284669,
      },
    ];
    const uploaded: Array<{ mac: string; bytes: number }> = [];

    const mockApClient = {
      fetchApStats: async () => ({
        alias: 'OEPL-AP-TEST',
        hw: 'ESP32-S3',
        online: true,
        channel: 27,
        tags: 1,
        pending: 0,
      }),
      fetchAllTags: async () => mockTags,
      uploadRaw: async (mac: string, payload: Uint8Array) => {
        uploaded.push({ mac, bytes: payload.length });
        return 'Ok, saved';
      },
    } as unknown as OeplApClient;

    const ctx = await createHubApp({ dataDir: tmpDir, apClient: mockApClient, skipInitialSync: true });
    apps.push(ctx);

    const health = await request(ctx.app).get('/api/health').expect(200);
    expect(health.body.ok).toBe(true);
    expect(health.body.plugins).toBe(7);
    expect(health.body.layouts).toBe(7);

    const plugins = await request(ctx.app).get('/api/plugins').expect(200);
    const weatherMeta = plugins.body.plugins.find((p: { id: string }) => p.id === 'swiss-weather');
    expect(weatherMeta).toBeTruthy();
    expect(weatherMeta.tiles.map((t: { id: string }) => t.id)).toEqual([
      'current-today',
      'upcoming-vertical',
      'upcoming-horizontal',
      'chart-24h',
    ]);
    expect(weatherMeta.globalConfig.postalCode).toBe('800100');

    // Update global plugin settings
    const updSettings = await request(ctx.app)
      .put('/api/plugins/swiss-weather/settings')
      .send({ config: { postalCode: '800100' } })
      .expect(200);
    expect(updSettings.body.plugin.globalConfig.postalCode).toBe('800100');

    const layoutsRes = await request(ctx.app).get('/api/layouts').expect(200);
    expect(layoutsRes.body.layouts).toHaveLength(7);
    expect(layoutsRes.body.layouts[0].id).toBe('default-weather-420');
    expect(layoutsRes.body.layouts[0].tileCount).toBe(6);

    // Sync mock AP tag -> starts unbound
    const syncRes = await request(ctx.app).post('/api/tags/sync').expect(200);
    expect(syncRes.body.tags).toHaveLength(1);
    expect(syncRes.body.tags[0].previewStatus).toBe('unbound');

    // Bind tag to default layout with custom per-tag schedule
    const bindRes = await request(ctx.app)
      .put('/api/tags/AA11223344556677/binding')
      .send({
        layoutId: 'default-weather-420',
        colorMode: 'bwr',
        schedule: { mode: 'interval', everyMinutes: 30, timezone: 'Europe/Zurich' },
      })
      .expect(200);
    expect(bindRes.body.tag.previewStatus).toBe('bound_pending');
    expect(bindRes.body.tag.boundLayoutName).toBe('4.2"天气');
    expect(bindRes.body.tag.binding.schedule.everyMinutes).toBe(30);
    expect(bindRes.body.tag.nextRuns.length).toBeGreaterThan(0);

    // Single-tile free-size preview at arbitrary dimensions
    const tilePrev = await request(ctx.app)
      .post('/api/preview/tile')
      .send({
        pluginId: 'swiss-weather',
        tileType: 'upcoming-vertical',
        scenarioId: 'sunny',
        width: 215,
        height: 185,
        colorMode: 'bwr',
        config: { days: 4, showPrecipitation: true },
      })
      .expect(200);
    expect(tilePrev.body.width).toBe(215);
    expect(tilePrev.body.height).toBe(185);
    expect(tilePrev.body.pngDataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(Array.isArray(tilePrev.body.textHitBoxes)).toBe(true);
    expect(tilePrev.body.textHitBoxes.length).toBeGreaterThan(0);

    // Draft layout preview using mock data
    const draftPrev = await request(ctx.app)
      .post('/api/layouts/preview')
      .send({
        layoutId: 'default-weather-420',
        tree: layoutsRes.body.layouts[0].tree,
        style: layoutsRes.body.layouts[0].style,
        canvas: { width: 400, height: 300, colorMode: 'bwr' },
        useMock: true,
        scenarioMap: { 'swiss-weather': 'sunny' },
      })
      .expect(200);
    expect(draftPrev.body.tileRects).toHaveLength(6);
    expect(draftPrev.body.dividers).toHaveLength(5);
    expect(draftPrev.body.pngDataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(draftPrev.body.textHitBoxes.length).toBeGreaterThan(0);

    // Switching per-plugin mock scenario updates rendered layout hash & summary
    const draftRainPrev = await request(ctx.app)
      .post('/api/layouts/preview')
      .send({
        layoutId: 'default-weather-420',
        tree: layoutsRes.body.layouts[0].tree,
        style: layoutsRes.body.layouts[0].style,
        canvas: { width: 400, height: 300, colorMode: 'bwr' },
        useMock: true,
        scenarioMap: { 'swiss-weather': 'heavy-rain' },
      })
      .expect(200);
    expect(draftRainPrev.body.contentHash).not.toBe(draftPrev.body.contentHash);
    expect(draftRainPrev.body.summary).not.toBe(draftPrev.body.summary);

    // Push draft layout to tag -> archives blob + history
    const pushRes = await request(ctx.app)
      .post('/api/layouts/push-preview')
      .send({
        mac: 'AA11223344556677',
        layoutId: 'default-weather-420',
        tree: layoutsRes.body.layouts[0].tree,
        style: layoutsRes.body.layouts[0].style,
        useMock: true,
      })
      .expect(200);
    expect(pushRes.body.ok).toBe(true);
    expect(uploaded).toHaveLength(1);

    const hash = pushRes.body.payloadHash;
    const imgPng = await request(ctx.app).get(`/api/images/${hash}.png`).expect(200);
    expect(imgPng.headers['content-type']).toContain('image/png');
    const imgBin = await request(ctx.app).get(`/api/images/${hash}.bin`).expect(200);
    expect(imgBin.headers['content-type']).toContain('application/octet-stream');

    const hist = await request(ctx.app).get('/api/tags/AA11223344556677/history').expect(200);
    expect(hist.body.items).toHaveLength(1);
    expect(hist.body.items[0].payloadHash).toBe(hash);
  }, 15_000);

  it('supports unified plugin lookup, MRU recent places (max 10, label preservation, delete/clear), and auto-recording on settings/layout saves', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-lookup-'));
    tmpDirs.push(tmpDir);

    const ctx = await createHubApp({ dataDir: tmpDir, skipInitialSync: true });
    apps.push(ctx);

    // Seed disk cache for MeteoSwiss places so lookup works offline
    const cacheDir = path.join(tmpDir, 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, 'meteoswiss-plz.json'),
      JSON.stringify({
        fetchedAtMs: Date.now(),
        places: [
          { plz6: '800100', plz4: '8001', name: 'Zürich', elevation: 408 },
          { plz6: '300400', plz4: '3004', name: 'Bern', elevation: 536 },
          { plz6: '120100', plz4: '1201', name: 'Genève', elevation: 381 },
        ],
      }),
      'utf8'
    );

    // Lookup swiss-weather
    const wLookup = await request(ctx.app)
      .post('/api/plugins/swiss-weather/lookup')
      .send({ fieldKey: 'postalCode', query: 'Zurich' })
      .expect(200);
    expect(wLookup.body.items[0]).toMatchObject({
      value: '800100',
      label: 'Zürich',
      subtitle: 'PLZ 8001 · 408m',
    });

    // Record rich entry then verify saving bare ID via settings preserves label
    await request(ctx.app)
      .post('/api/plugins/swiss-weather/recents')
      .send({ fieldKey: 'postalCode', value: '300400', label: 'Bern', subtitle: 'PLZ 3004 · 536m' })
      .expect(200);

    await request(ctx.app)
      .put('/api/plugins/swiss-weather/settings')
      .send({ config: { postalCode: '800100' } })
      .expect(200);

    // Layout save records override into recents
    await request(ctx.app)
      .post('/api/layouts')
      .send({
        name: 'Geneva Weather',
        tree: {
          id: 't1',
          kind: 'tile',
          pluginId: 'swiss-weather',
          tileType: 'current-today',
          config: { postalCode: '120100' },
        },
      })
      .expect(201);

    const recentsAfter = await request(ctx.app)
      .get('/api/plugins/swiss-weather/recents?fieldKey=postalCode')
      .expect(200);
    expect(recentsAfter.body.items.map((i: { value: string }) => i.value)).toEqual([
      '120100',
      '800100',
      '300400',
    ]);
    expect(recentsAfter.body.items[0].label).toBe('Genève');
    expect(recentsAfter.body.items[1].label).toBe('Zürich');

    // Bare-ID record preserves rich label
    const bareSave = await request(ctx.app)
      .post('/api/plugins/swiss-weather/recents')
      .send({ fieldKey: 'postalCode', value: '300400', label: '300400' })
      .expect(200);
    expect(bareSave.body.items[0].value).toBe('300400');
    expect(bareSave.body.items[0].label).toBe('Bern');

    // Trim to max 10 items
    for (let i = 0; i < 12; i++) {
      await request(ctx.app)
        .post('/api/plugins/swiss-stationboard/recents')
        .send({ fieldKey: 'stationId', value: `850000${i}`, label: `Station ${i}` })
        .expect(200);
    }
    const sbRecents = await request(ctx.app)
      .get('/api/plugins/swiss-stationboard/recents?fieldKey=stationId')
      .expect(200);
    expect(sbRecents.body.items).toHaveLength(10);
    expect(sbRecents.body.items[0].value).toBe('85000011');

    // Single delete + clear all
    const delOne = await request(ctx.app)
      .delete('/api/plugins/swiss-stationboard/recents?fieldKey=stationId&value=85000011')
      .expect(200);
    expect(delOne.body.deleted).toBe(1);
    expect(delOne.body.items).toHaveLength(9);

    const clearAll = await request(ctx.app)
      .delete('/api/plugins/swiss-stationboard/recents?fieldKey=stationId&all=1')
      .expect(200);
    expect(clearAll.body.items).toHaveLength(0);

    // SBB lookup returns error when no API key is configured
    const missingKey = await request(ctx.app)
      .post('/api/plugins/swiss-stationboard/lookup')
      .send({ fieldKey: 'stationId', query: 'Bern' })
      .expect(400);
    expect(String(missingKey.body.error)).toMatch(/API key/i);

    // Plugin metadata includes recentPlaces map
    const pluginsMeta = await request(ctx.app).get('/api/plugins').expect(200);
    const wMeta = pluginsMeta.body.plugins.find((p: { id: string }) => p.id === 'swiss-weather');
    expect(wMeta.recentPlaces.postalCode.length).toBeGreaterThanOrEqual(3);
  });

  it('does not prematurely abort AbortSignal on async POST /api/plugins/:id/lookup calls (regression test for req.on("close"))', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-lookup-abort-'));
    tmpDirs.push(tmpDir);

    const ctx = await createHubApp({ dataDir: tmpDir, skipInitialSync: true });
    apps.push(ctx);

    const seenAborted: boolean[] = [];
    const sampleCsv = [
      'point_id;point_type_id;station_abbr;postal_code;point_name;point_type_de;point_type_fr;point_type_it;point_type_en;point_height_masl',
      '800100;2;;8001;Zürich;PLZ;NPA;CAP;Postal code center;408.0',
    ].join('\r\n');
    const latin1Bytes = Uint8Array.from(sampleCsv, (ch) => ch.charCodeAt(0) & 0xff);

    const sampleOjp = `<?xml version="1.0" encoding="UTF-8"?>
<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" version="2.0">
  <OJPResponse>
    <siri:ServiceDelivery>
      <OJPLocationInformationDelivery>
        <PlaceResult>
          <Place>
            <StopPlace>
              <StopPlaceRef>ch:1:sloid:7000</StopPlaceRef>
              <StopPlaceName><Text>Bern</Text></StopPlaceName>
            </StopPlace>
            <Mode><PtMode>rail</PtMode></Mode>
          </Place>
          <Probability>1.0</Probability>
        </PlaceResult>
      </OJPLocationInformationDelivery>
    </siri:ServiceDelivery>
  </OJPResponse>
</OJP>`;

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      seenAborted.push(Boolean(init?.signal?.aborted));
      // Simulate async delay so any premature abort would trigger during the request
      await new Promise((r) => setTimeout(r, 15));
      if (String(url).includes('meteoschweiz')) {
        return new Response(latin1Bytes, { status: 200, headers: { 'Content-Type': 'text/csv' } });
      }
      return new Response(sampleOjp, { status: 200, headers: { 'Content-Type': 'application/xml' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. Uncached weather lookup over POST
    const weatherRes = await request(ctx.app)
      .post('/api/plugins/swiss-weather/lookup')
      .send({ fieldKey: 'postalCode', query: 'Zurich' })
      .expect(200);
    expect(weatherRes.body.items[0]).toMatchObject({ value: '800100', label: 'Zürich' });

    // 2. SBB lookup with draft context.apiKey over POST
    const sbbRes = await request(ctx.app)
      .post('/api/plugins/swiss-stationboard/lookup')
      .send({
        fieldKey: 'stationId',
        query: 'Bern',
        context: { apiKey: 'draft-ojp-token' },
      })
      .expect(200);
    expect(sbbRes.body.items[0]).toMatchObject({ value: 'ch:1:sloid:7000', label: 'Bern' });

    expect(seenAborted).toEqual([false, false]);
  });
});
