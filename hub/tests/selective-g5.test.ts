import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HubDatabase } from '../server/db.js';
import { PluginFetchCache } from '../server/engine/fetchCache.js';
import { HubRunner } from '../server/engine/runner.js';
import type { OeplApClient, UploadRawOptions } from '../server/oepl/client.js';
import {
  OEPL_CAP_SUPPORTS_SELECTIVE,
  OEPL_DATATYPE_SELECTIVE_G5,
  OEPL_G5_FLAG_2BPP,
  OEPL_G5_FLAG_SELECTIVE_BWR,
  OEPL_G5_FLAG_SELECTIVE_FAST,
  decodeG5Plane,
  encodeSelectiveG5,
} from '../server/oepl/g5.js';
import { decodePngToRgba, encodeRgbaToPng } from '../server/oepl/png.js';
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

const WHITE: [number, number, number] = [247, 246, 242];
const BLACK: [number, number, number] = [22, 22, 22];
const RED: [number, number, number] = [200, 32, 32];

function makeCanvas(w: number, h: number, fill: [number, number, number]): Uint8Array {
  const buf = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    buf[o] = fill[0];
    buf[o + 1] = fill[1];
    buf[o + 2] = fill[2];
    buf[o + 3] = 255;
  }
  return buf;
}

function fillRect(
  buf: Uint8Array,
  w: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  col: [number, number, number]
): void {
  for (let y = y0; y < y0 + rh; y++) {
    for (let x = x0; x < x0 + rw; x++) {
      const o = (y * w + x) * 4;
      buf[o] = col[0];
      buf[o + 1] = col[1];
      buf[o + 2] = col[2];
      buf[o + 3] = 255;
    }
  }
}

function readPlaneBit(plane: Uint8Array, w: number, x: number, y: number): number {
  const bitPos = y * w + x;
  return (plane[bitPos >> 3] >> (7 - (bitPos & 7))) & 1;
}

describe('PNG decode round-trip & Selective G5 multi-region encoder', () => {
  it('round-trips encodeRgbaToPng -> decodePngToRgba losslessly', () => {
    const w = 32;
    const h = 16;
    const src = makeCanvas(w, h, WHITE);
    fillRect(src, w, 4, 2, 10, 6, BLACK);
    fillRect(src, w, 18, 8, 8, 5, RED);
    const png = encodeRgbaToPng(src, w, h);
    const decoded = decodePngToRgba(png);
    expect(decoded.width).toBe(w);
    expect(decoded.height).toBe(h);
    expect(Buffer.from(decoded.rgba).equals(Buffer.from(src))).toBe(true);
  });

  it('encodes 2 disjoint dirty rectangles compactly with exact (p0,p1) truth table and mode flags', () => {
    const w = 800;
    const h = 480;
    const prev = makeCanvas(w, h, WHITE);
    fillRect(prev, w, 660, 12, 40, 18, BLACK); // old clock digits
    fillRect(prev, w, 660, 220, 60, 40, BLACK); // old sensor digits

    // Case 1: BW-only update across 2 disjoint rectangles (clock + sensor card)
    const nextBw = new Uint8Array(prev);
    fillRect(nextBw, w, 660, 12, 40, 18, WHITE);
    fillRect(nextBw, w, 710, 12, 40, 18, BLACK);
    fillRect(nextBw, w, 660, 220, 60, 40, WHITE);
    fillRect(nextBw, w, 725, 220, 50, 40, BLACK);

    const tileRects = [
      { x: 640, y: 0, width: 160, height: 40 },
      { x: 648, y: 208, width: 152, height: 272 },
    ];
    const selFast = encodeSelectiveG5({
      prevRgba: prev,
      nextRgba: nextBw,
      width: w,
      height: h,
      bufRot: 0,
      rotate: 0,
      tileRects,
    });

    expect(selFast.datatype).toBe(OEPL_DATATYPE_SELECTIVE_G5);
    expect(selFast.mode).toBe('bw-fast');
    expect(selFast.formatLabel).toBe('SelG5-BW-Fast');
    expect(selFast.flags).toBe(OEPL_G5_FLAG_2BPP | OEPL_G5_FLAG_SELECTIVE_FAST);
    expect(selFast.payloadBytes).toBeLessThan(2048);

    const dv = new DataView(selFast.payload.buffer);
    const c0Len = dv.getUint32(8, true);
    const c1Len = dv.getUint32(12, true);
    const p0 = decodeG5Plane(selFast.payload.subarray(16, 16 + c0Len), w, h);
    const p1 = decodeG5Plane(selFast.payload.subarray(16 + c0Len, 16 + c0Len + c1Len), w, h);

    // Outside dirty rects -> HOLD (0, 0)
    expect([readPlaneBit(p0, w, 100, 100), readPlaneBit(p1, w, 100, 100)]).toEqual([0, 0]);
    // Cleared clock pixel -> WHITE (1, 0)
    expect([readPlaneBit(p0, w, 680, 20), readPlaneBit(p1, w, 680, 20)]).toEqual([1, 0]);
    // New black sensor pixel -> BLACK (0, 1)
    expect([readPlaneBit(p0, w, 740, 235), readPlaneBit(p1, w, 740, 235)]).toEqual([0, 1]);

    // Case 2: Introducing Red selects 4-state BWR
    const nextBwr = new Uint8Array(nextBw);
    fillRect(nextBwr, w, 730, 212, 60, 20, RED);
    const selBwr = encodeSelectiveG5({
      prevRgba: prev,
      nextRgba: nextBwr,
      width: w,
      height: h,
      bufRot: 0,
      rotate: 0,
      tileRects,
    });
    expect(selBwr.mode).toBe('bwr');
    expect(selBwr.formatLabel).toBe('SelG5-BWR');
    expect(selBwr.flags).toBe(OEPL_G5_FLAG_2BPP | OEPL_G5_FLAG_SELECTIVE_BWR);
    expect(selBwr.payloadBytes).toBeLessThan(2048);

    const dvR = new DataView(selBwr.payload.buffer);
    const c0R = dvR.getUint32(8, true);
    const c1R = dvR.getUint32(12, true);
    const p0R = decodeG5Plane(selBwr.payload.subarray(16, 16 + c0R), w, h);
    const p1R = decodeG5Plane(selBwr.payload.subarray(16 + c0R, 16 + c0R + c1R), w, h);
    // Red pixel -> (1, 1)
    expect([readPlaneBit(p0R, w, 750, 220), readPlaneBit(p1R, w, 750, 220)]).toEqual([1, 1]);

    // Case 3: Clearing old Red to B&W selects safe non-fast 3-state BW (clears Red completely)
    const selClearRed = encodeSelectiveG5({
      prevRgba: nextBwr,
      nextRgba: nextBw,
      width: w,
      height: h,
      bufRot: 0,
      rotate: 0,
      tileRects,
    });
    expect(selClearRed.mode).toBe('bw');
    expect(selClearRed.formatLabel).toBe('SelG5-BW');
    expect(selClearRed.flags).toBe(OEPL_G5_FLAG_2BPP);
    expect(selClearRed.hasOldRed).toBe(true);
    expect(selClearRed.hasNewRed).toBe(false);
  });

  it('clamps 2px dilation inside tile boundaries and honors bufRot/rotate transforms', () => {
    const w = 64;
    const h = 32;
    const prev = makeCanvas(w, h, WHITE);
    const next = new Uint8Array(prev);
    // Dirty pixel right on tile boundary x=32
    fillRect(next, w, 32, 10, 1, 1, BLACK);
    const tileRects = [
      { x: 0, y: 0, width: 32, height: 32 },
      { x: 32, y: 0, width: 32, height: 32 },
    ];
    const sel = encodeSelectiveG5({
      prevRgba: prev,
      nextRgba: next,
      width: w,
      height: h,
      bufRot: 0,
      rotate: 0,
      tileRects,
      dilateRadius: 2,
    });
    const dv = new DataView(sel.payload.buffer);
    const c0Len = dv.getUint32(8, true);
    const c1Len = dv.getUint32(12, true);
    const p0 = decodeG5Plane(sel.payload.subarray(16, 16 + c0Len), w, h);
    const p1 = decodeG5Plane(sel.payload.subarray(16 + c0Len, 16 + c0Len + c1Len), w, h);
    // Neighbor tile x=31 must remain HOLD (0, 0)
    expect([readPlaneBit(p0, w, 31, 10), readPlaneBit(p1, w, 31, 10)]).toEqual([0, 0]);
    // Inside tile x=33,34 dilated -> WHITE (1, 0)
    expect([readPlaneBit(p0, w, 33, 10), readPlaneBit(p1, w, 33, 10)]).toEqual([1, 0]);
    expect([readPlaneBit(p0, w, 34, 10), readPlaneBit(p1, w, 34, 10)]).toEqual([1, 0]);
    // x=35 outside radius 2 -> HOLD (0, 0)
    expect([readPlaneBit(p0, w, 35, 10), readPlaneBit(p1, w, 35, 10)]).toEqual([0, 0]);

    // Check 90-degree rotation (rotate=1: logical 32x64 -> buffer 64x32)
    const prevR = makeCanvas(32, 64, WHITE);
    const nextR = new Uint8Array(prevR);
    fillRect(nextR, 32, 2, 5, 1, 1, RED);
    const selR = encodeSelectiveG5({
      prevRgba: prevR,
      nextRgba: nextR,
      width: 32,
      height: 64,
      bufRot: 0,
      rotate: 1,
      dilateRadius: 0,
    });
    const dvR = new DataView(selR.payload.buffer);
    expect(dvR.getUint16(4, true)).toBe(64);
    expect(dvR.getUint16(6, true)).toBe(32);
    const r0Len = dvR.getUint32(8, true);
    const r1Len = dvR.getUint32(12, true);
    const rp0 = decodeG5Plane(selR.payload.subarray(16, 16 + r0Len), 64, 32);
    const rp1 = decodeG5Plane(selR.payload.subarray(16 + r0Len, 16 + r0Len + r1Len), 64, 32);
    // effRot=1: (sx=2, sy=5) -> (dx=64-1-5=58, dy=2)
    expect([readPlaneBit(rp0, 64, 58, 2), readPlaneBit(rp1, 64, 58, 2)]).toEqual([1, 1]);
    expect([readPlaneBit(rp0, 64, 2, 5), readPlaneBit(rp1, 64, 2, 5)]).toEqual([0, 0]);
  });
});

describe('HubRunner automatic selective G5 push behavior', () => {
  it('uses 0x32 on synced multi-region diffs, skips unchanged, falls back on force/desync/unsupported/streak', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-selg5-'));
    tmpDirs.push(tmpDir);

    const db = new HubDatabase(tmpDir);
    const imageStore = new ImageStore(db);
    const uploadStore = new UploadStore(tmpDir);
    const registry = new PluginRegistry();

    let clockStr = '21:00';
    let sensorStr = '23.8 C';
    let sensorColor = '#000000';
    const testPlugin: EpaperPlugin<Record<string, unknown>, { clock: string; sensor: string; color: string }> = {
      id: 'test-sel',
      name: 'Test Selective',
      version: '1.0.0',
      description: 'Test',
      globalConfigSchema: [],
      dataConfigSchema: [],
      async fetchData() {
        return {
          data: { clock: clockStr, sensor: sensorStr, color: sensorColor },
          contentHash: `${clockStr}|${sensorStr}|${sensorColor}`,
          summary: `${clockStr} ${sensorStr}`,
        };
      },
      tiles: [
        {
          id: 'clock-tile',
          name: 'Clock',
          description: 'Clock',
          configSchema: [],
          render(data, rect) {
            return {
              kind: 'svg',
              svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}">
                <rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/>
                <text x="16" y="40" font-size="24" fill="#000000">${data.clock}</text>
              </svg>`,
            };
          },
        },
        {
          id: 'sensor-tile',
          name: 'Sensor',
          description: 'Sensor',
          configSchema: [],
          render(data, rect) {
            return {
              kind: 'svg',
              svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}">
                <rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/>
                <text x="16" y="60" font-size="26" fill="${data.color}">${data.sensor}</text>
              </svg>`,
            };
          },
        },
      ],
    };
    registry.register(testPlugin);

    const SEL_MAC = 'A4C138FFFE467B19';
    const OLD_MAC = 'A4C138FFFE467B20';
    const uploads: Array<{ mac: string; datatype: number; bytes: number; hash: string }> = [];
    const tagMap = new Map<string, { apHash: string; capabilities: number }>([
      [SEL_MAC, { apHash: '', capabilities: 8 | OEPL_CAP_SUPPORTS_SELECTIVE }],
      [OLD_MAC, { apHash: '', capabilities: 8 }],
    ]);

    const buildMockTags = () => [
      {
        mac: SEL_MAC,
        alias: 'Living Room 750',
        hwType: 0x36,
        typeName: '7.5" BWR',
        width: 800,
        height: 480,
        hwColor: 'BWR',
        bpp: 2,
        bufRot: 0,
        capabilities: tagMap.get(SEL_MAC)!.capabilities,
        apRotate: 0,
        apLut: 4,
        apInvert: false,
        pullIntervalSec: 0,
        effectivePullSec: 40,
        batteryMv: 3300,
        rssi: -68,
        lqi: 90,
        temperature: 25,
        apHash: tagMap.get(SEL_MAC)!.apHash,
        pending: 0,
        lastSeen: 1000,
      },
      {
        mac: OLD_MAC,
        alias: 'Legacy 750',
        hwType: 0x36,
        typeName: '7.5" BWR',
        width: 800,
        height: 480,
        hwColor: 'BWR',
        bpp: 2,
        bufRot: 0,
        capabilities: tagMap.get(OLD_MAC)!.capabilities,
        apRotate: 0,
        apLut: 4,
        apInvert: false,
        pullIntervalSec: 0,
        effectivePullSec: 40,
        batteryMv: 3300,
        rssi: -70,
        lqi: 85,
        temperature: 25,
        apHash: tagMap.get(OLD_MAC)!.apHash,
        pending: 0,
        lastSeen: 1000,
      },
    ];

    const fakeApClient = {
      fetchAllTags: async () => buildMockTags(),
      fetchApStats: async () => ({ alias: 'MOCK', hw: 'MOCK', online: true, channel: 27, tags: 2, pending: 0 }),
      uploadRaw: async (mac: string, payload: Uint8Array, opts: UploadRawOptions) => {
        const hash = crypto.createHash('md5').update(payload).digest('hex');
        uploads.push({ mac, datatype: opts.datatype, bytes: payload.length, hash });
        const st = tagMap.get(mac)!;
        st.apHash = hash;
        return 'Ok, saved';
      },
    } as unknown as OeplApClient;

    const layout = db.createLayout({
      id: 'layout-sel',
      name: 'Selective Layout',
      tree: {
        id: 'root',
        kind: 'split',
        direction: 'row',
        ratio: 0.75,
        first: { id: 'clock', kind: 'tile', pluginId: 'test-sel', tileType: 'clock-tile', config: {} },
        second: { id: 'sensor', kind: 'tile', pluginId: 'test-sel', tileType: 'sensor-tile', config: {} },
      },
    });
    db.upsertBinding(SEL_MAC, { layoutId: layout.id, lut: 4 });
    db.upsertBinding(OLD_MAC, { layoutId: layout.id, lut: 4 });

    const runner = new HubRunner(db, registry, fakeApClient, imageStore, uploadStore, new PluginFetchCache(0));
    const syncTags = async () => {
      await runner.apManager.syncAllAps();
    };
    await syncTags();

    // 1. Initial push: both tags get full G5 (0x31)
    const r1 = await runner.runLayout(layout.id, 'schedule', false);
    expect(r1.status).toBe('ok');
    expect(uploads.filter((u) => u.mac === SEL_MAC).at(-1)?.datatype).toBe(0x31);
    expect(uploads.filter((u) => u.mac === OLD_MAC).at(-1)?.datatype).toBe(0x31);
    await syncTags();

    // 2. Multi-region BW diff: SEL_MAC uses 0x32, OLD_MAC uses full 0x31
    clockStr = '21:05';
    sensorStr = '24.2 C';
    const r2 = await runner.runLayout(layout.id, 'schedule', false);
    expect(r2.status).toBe('ok');
    const selPush2 = uploads.filter((u) => u.mac === SEL_MAC).at(-1)!;
    const oldPush2 = uploads.filter((u) => u.mac === OLD_MAC).at(-1)!;
    expect(selPush2.datatype).toBe(OEPL_DATATYPE_SELECTIVE_G5);
    expect(oldPush2.datatype).toBe(0x31);
    await syncTags();

    // 3. Unchanged push skips both
    const cntBefore3 = uploads.length;
    const r3 = await runner.runLayout(layout.id, 'schedule', false);
    expect(r3.status).toBe('unchanged');
    expect(uploads.length).toBe(cntBefore3);

    // 4. Force push sends full 0x31
    const r4 = await runner.runLayout(layout.id, 'force', true);
    expect(r4.status).toBe('ok');
    expect(uploads.filter((u) => u.mac === SEL_MAC).at(-1)?.datatype).toBe(0x31);
    await syncTags();

    // 5. Desynced apHash sends full 0x31
    tagMap.get(SEL_MAC)!.apHash = '00000000000000000000000000000000';
    await syncTags();
    sensorStr = '25.0 C';
    await runner.runLayout(layout.id, 'schedule', false);
    expect(uploads.filter((u) => u.mac === SEL_MAC).at(-1)?.datatype).toBe(0x31);
    await syncTags();

    // 6. 10 consecutive selective pushes trigger periodic full 0x31 on the 11th push
    for (let i = 1; i <= 10; i++) {
      sensorStr = `${25 + i * 0.1}`;
      await runner.runLayout(layout.id, 'schedule', false);
      expect(uploads.filter((u) => u.mac === SEL_MAC).at(-1)?.datatype).toBe(OEPL_DATATYPE_SELECTIVE_G5);
      await syncTags();
    }
    expect(db.countConsecutiveSelectivePushes(SEL_MAC, 10)).toBe(10);
    sensorStr = '29.9 C';
    sensorColor = '#FF0000';
    await runner.runLayout(layout.id, 'schedule', false);
    expect(uploads.filter((u) => u.mac === SEL_MAC).at(-1)?.datatype).toBe(0x31);

    db.close();
  });

  it('persists selectiveMode/selectiveFullInterval without changing settings_hash and honors manual selective test', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-selpolicy-'));
    tmpDirs.push(tmpDir);

    const db = new HubDatabase(tmpDir);
    const imageStore = new ImageStore(db);
    const uploadStore = new UploadStore(tmpDir);
    const registry = new PluginRegistry();

    let clockStr = '10:00';
    let sensorStr = '21.0 C';
    const testPlugin: EpaperPlugin<Record<string, unknown>, { clock: string; sensor: string }> = {
      id: 'test-policy',
      name: 'Test Policy',
      version: '1.0.0',
      description: 'Test',
      globalConfigSchema: [],
      dataConfigSchema: [],
      async fetchData() {
        return {
          data: { clock: clockStr, sensor: sensorStr },
          contentHash: `${clockStr}|${sensorStr}`,
          summary: `${clockStr} ${sensorStr}`,
        };
      },
      tiles: [
        {
          id: 'clock-tile',
          name: 'Clock',
          description: 'Clock',
          configSchema: [],
          render(data, rect) {
            return {
              kind: 'svg',
              svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}">
                <rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/>
                <text x="16" y="40" font-size="24" fill="#000000">${data.clock}</text>
              </svg>`,
            };
          },
        },
        {
          id: 'sensor-tile',
          name: 'Sensor',
          description: 'Sensor',
          configSchema: [],
          render(data, rect) {
            return {
              kind: 'svg',
              svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}">
                <rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/>
                <text x="16" y="60" font-size="26" fill="#000000">${data.sensor}</text>
              </svg>`,
            };
          },
        },
      ],
    };
    registry.register(testPlugin);

    const MAC = 'A4C138FFFE467B99';
    const uploads: Array<{ datatype: number; bytes: number; hash: string }> = [];
    const tagState = { apHash: '' };

    const fakeApClient = {
      fetchAllTags: async () => [
        {
          mac: MAC,
          alias: 'Policy 750',
          hwType: 0x36,
          typeName: '7.5" BWR',
          width: 800,
          height: 480,
          hwColor: 'BWR',
          bpp: 2,
          bufRot: 0,
          capabilities: 8 | OEPL_CAP_SUPPORTS_SELECTIVE,
          apRotate: 0,
          apLut: 4,
          apInvert: false,
          pullIntervalSec: 0,
          effectivePullSec: 40,
          batteryMv: 3300,
          rssi: -68,
          lqi: 90,
          temperature: 25,
          apHash: tagState.apHash,
          pending: 0,
          lastSeen: 1000,
        },
      ],
      fetchApStats: async () => ({ alias: 'MOCK', hw: 'MOCK', online: true, channel: 27, tags: 1, pending: 0 }),
      uploadRaw: async (_mac: string, payload: Uint8Array, opts: UploadRawOptions) => {
        const hash = crypto.createHash('md5').update(payload).digest('hex');
        uploads.push({ datatype: opts.datatype, bytes: payload.length, hash });
        tagState.apHash = hash;
        return 'Ok, saved';
      },
    } as unknown as OeplApClient;

    const layout = db.createLayout({
      id: 'layout-policy',
      name: 'Policy Layout',
      tree: {
        id: 'root',
        kind: 'split',
        direction: 'row',
        ratio: 0.75,
        first: { id: 'clock', kind: 'tile', pluginId: 'test-policy', tileType: 'clock-tile', config: {} },
        second: { id: 'sensor', kind: 'tile', pluginId: 'test-policy', tileType: 'sensor-tile', config: {} },
      },
    });

    // 1. Default values & settings_hash invariance
    db.upsertBinding(MAC, { layoutId: layout.id, lut: 4 });
    const row0 = db.getBindingRow(MAC)!;
    expect(row0.selective_mode).toBe('auto');
    expect(row0.selective_full_interval).toBe(10);
    const initialSettingsHash = row0.settings_hash;

    const dto1 = db.upsertBinding(MAC, { selectiveMode: 'full_only', selectiveFullInterval: 2 });
    const row1 = db.getBindingRow(MAC)!;
    expect(dto1.selectiveMode).toBe('full_only');
    expect(dto1.selectiveFullInterval).toBe(2);
    expect(row1.settings_hash).toBe(initialSettingsHash);

    const runner = new HubRunner(db, registry, fakeApClient, imageStore, uploadStore, new PluginFetchCache(0));
    await runner.apManager.syncAllAps();

    // Initial push: full 0x31
    await runner.runLayout(layout.id, 'schedule', false);
    expect(uploads.at(-1)?.datatype).toBe(0x31);
    await runner.apManager.syncAllAps();

    // 2. full_only blocks auto selective, while explicit mode:'selective' still uses 0x32
    sensorStr = '21.5 C';
    await runner.runLayout(layout.id, 'schedule', false);
    expect(uploads.at(-1)?.datatype).toBe(0x31);
    await runner.apManager.syncAllAps();

    // Unchanged manual selective test skips cleanly
    const skipDetail = await runner.pushSingleDisplay(MAC, { mode: 'selective' });
    expect(skipDetail.action).toBe('skipped');
    expect(skipDetail.reason).toBe('bitmap_unchanged');

    // Changed pixels with explicit mode:'selective' sends 0x32 despite full_only
    sensorStr = '22.0 C';
    const selDetail = await runner.pushSingleDisplay(MAC, { mode: 'selective' });
    expect(selDetail.action).toBe('pushed');
    expect(uploads.at(-1)?.datatype).toBe(OEPL_DATATYPE_SELECTIVE_G5);
    await runner.apManager.syncAllAps();

    // 3. Auto mode with selectiveFullInterval=2: 2 selective then full on 3rd
    db.upsertBinding(MAC, { selectiveMode: 'auto', selectiveFullInterval: 2 });
    sensorStr = '22.5 C';
    await runner.runLayout(layout.id, 'schedule', false);
    expect(uploads.at(-1)?.datatype).toBe(OEPL_DATATYPE_SELECTIVE_G5);
    await runner.apManager.syncAllAps();

    // Streak is now 2 -> next auto push must fall back to full 0x31
    expect(db.countConsecutiveSelectivePushes(MAC, 2)).toBe(2);
    clockStr = '10:05';
    await runner.runLayout(layout.id, 'schedule', false);
    expect(uploads.at(-1)?.datatype).toBe(0x31);
    await runner.apManager.syncAllAps();

    // 4. selectiveFullInterval=0 disables automatic full-refresh cap
    db.upsertBinding(MAC, { selectiveMode: 'auto', selectiveFullInterval: 0 });
    for (let i = 1; i <= 12; i++) {
      sensorStr = `${23 + i * 0.1}`;
      await runner.runLayout(layout.id, 'schedule', false);
      expect(uploads.at(-1)?.datatype).toBe(OEPL_DATATYPE_SELECTIVE_G5);
      await runner.apManager.syncAllAps();
    }

    // 5. Explicit mode:'selective' bypasses finite streak cap, reports selective_fallback when desynced
    db.upsertBinding(MAC, { selectiveMode: 'auto', selectiveFullInterval: 2 });
    expect(db.countConsecutiveSelectivePushes(MAC, 2)).toBe(2);
    sensorStr = '29.1 C';
    const selBypass = await runner.pushSingleDisplay(MAC, { mode: 'selective' });
    expect(selBypass.action).toBe('pushed');
    expect(uploads.at(-1)?.datatype).toBe(OEPL_DATATYPE_SELECTIVE_G5);
    await runner.apManager.syncAllAps();

    tagState.apHash = '11111111111111111111111111111111';
    await runner.apManager.syncAllAps();
    sensorStr = '29.5 C';
    const selFallback = await runner.pushSingleDisplay(MAC, { mode: 'selective' });
    expect(selFallback.action).toBe('pushed');
    expect(uploads.at(-1)?.datatype).toBe(0x31);
    expect(selFallback.reason).toBe('selective_fallback:tag_not_synced');

    db.close();
  });

  it('re-pushes archived history blobs in full or selective mode and re-encodes 0x32 deltas on full push', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-pushblob-'));
    tmpDirs.push(tmpDir);

    const db = new HubDatabase(tmpDir);
    const imageStore = new ImageStore(db);
    const uploadStore = new UploadStore(tmpDir);
    const registry = new PluginRegistry();

    let clockStr = '08:00';
    let sensorStr = '20.0 C';
    const testPlugin: EpaperPlugin<Record<string, unknown>, { clock: string; sensor: string }> = {
      id: 'test-blob',
      name: 'Test Blob',
      version: '1.0.0',
      description: 'Test',
      globalConfigSchema: [],
      dataConfigSchema: [],
      async fetchData() {
        return {
          data: { clock: clockStr, sensor: sensorStr },
          contentHash: `${clockStr}|${sensorStr}`,
          summary: `${clockStr} ${sensorStr}`,
        };
      },
      tiles: [
        {
          id: 'clock-tile',
          name: 'Clock',
          description: 'Clock',
          configSchema: [],
          render(data, rect) {
            return {
              kind: 'svg',
              svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}">
                <rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/>
                <text x="16" y="40" font-size="24" fill="#000000">${data.clock}</text>
              </svg>`,
            };
          },
        },
        {
          id: 'sensor-tile',
          name: 'Sensor',
          description: 'Sensor',
          configSchema: [],
          render(data, rect) {
            return {
              kind: 'svg',
              svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}">
                <rect width="${rect.width}" height="${rect.height}" fill="#FFFFFF"/>
                <text x="16" y="60" font-size="26" fill="#000000">${data.sensor}</text>
              </svg>`,
            };
          },
        },
      ],
    };
    registry.register(testPlugin);

    const MAC = 'A4C138FFFE467BAA';
    const uploads: Array<{ datatype: number; hash: string }> = [];
    const tagState = { apHash: '' };

    const fakeApClient = {
      fetchAllTags: async () => [
        {
          mac: MAC,
          alias: 'History 750',
          hwType: 0x36,
          typeName: '7.5" BWR',
          width: 800,
          height: 480,
          hwColor: 'BWR',
          bpp: 2,
          bufRot: 0,
          capabilities: 8 | OEPL_CAP_SUPPORTS_SELECTIVE,
          apRotate: 0,
          apLut: 4,
          apInvert: false,
          pullIntervalSec: 0,
          effectivePullSec: 40,
          batteryMv: 3300,
          rssi: -65,
          lqi: 90,
          temperature: 24,
          apHash: tagState.apHash,
          pending: 0,
          lastSeen: 1000,
        },
      ],
      fetchApStats: async () => ({ alias: 'MOCK', hw: 'MOCK', online: true, channel: 27, tags: 1, pending: 0 }),
      uploadRaw: async (_mac: string, payload: Uint8Array, opts: UploadRawOptions) => {
        const hash = crypto.createHash('md5').update(payload).digest('hex');
        uploads.push({ datatype: opts.datatype, hash });
        tagState.apHash = hash;
        return 'Ok, saved';
      },
    } as unknown as OeplApClient;

    const layout = db.createLayout({
      id: 'layout-blob',
      name: 'Blob Layout',
      tree: {
        id: 'root',
        kind: 'split',
        direction: 'row',
        ratio: 0.75,
        first: { id: 'clock', kind: 'tile', pluginId: 'test-blob', tileType: 'clock-tile', config: {} },
        second: { id: 'sensor', kind: 'tile', pluginId: 'test-blob', tileType: 'sensor-tile', config: {} },
      },
    });
    db.upsertBinding(MAC, { layoutId: layout.id, lut: 4 });

    const runner = new HubRunner(db, registry, fakeApClient, imageStore, uploadStore, new PluginFetchCache(0));
    await runner.apManager.syncAllAps();

    // 1. State A (full 0x31) -> State B (selective 0x32)
    await runner.runLayout(layout.id, 'schedule', false);
    const hashA = uploads.at(-1)!.hash;
    expect(uploads.at(-1)?.datatype).toBe(0x31);
    await runner.apManager.syncAllAps();

    sensorStr = '21.8 C';
    await runner.runLayout(layout.id, 'schedule', false);
    const hashB = uploads.at(-1)!.hash;
    expect(uploads.at(-1)?.datatype).toBe(OEPL_DATATYPE_SELECTIVE_G5);
    await runner.apManager.syncAllAps();

    // 2. Selective re-push back to State A sends 0x32 delta and updates last_pushed_bitmap_hash
    const resBackA = await runner.pushArchivedBlobToTag(MAC, hashA, 'selective');
    expect(resBackA.action).toBe('pushed');
    expect(uploads.at(-1)?.datatype).toBe(OEPL_DATATYPE_SELECTIVE_G5);
    expect(db.getBindingRow(MAC)?.last_pushed_bitmap_hash).toBe(resBackA.payloadHash);
    await runner.apManager.syncAllAps();

    // 3. Selective re-push to State A again skips (bitmap_unchanged)
    const resSkipA = await runner.pushArchivedBlobToTag(MAC, hashA, 'selective');
    expect(resSkipA.action).toBe('skipped');
    expect(resSkipA.reason).toBe('bitmap_unchanged');

    // 4. Full push of State B (originally archived as 0x32 delta) re-encodes from full PNG to 0x31
    const resFullB = await runner.pushArchivedBlobToTag(MAC, hashB, 'full');
    expect(resFullB.action).toBe('pushed');
    expect(uploads.at(-1)?.datatype).toBe(0x31);
    await runner.apManager.syncAllAps();

    // 5. Desynced tag falls back to full 0x31 with selective_fallback:tag_not_synced
    tagState.apHash = '22222222222222222222222222222222';
    await runner.apManager.syncAllAps();
    const resFallback = await runner.pushArchivedBlobToTag(MAC, hashA, 'selective');
    expect(resFallback.action).toBe('pushed');
    expect(uploads.at(-1)?.datatype).toBe(0x31);
    expect(resFallback.reason).toBe('selective_fallback:tag_not_synced');

    db.close();
  });
});
