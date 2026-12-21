import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHubApp, type HubAppContext } from '../server/app.js';
import type { OeplApClient, UploadRawOptions } from '../server/oepl/client.js';
import type { EpaperPlugin } from '../server/plugins/sdk.js';

const tmpDirs: string[] = [];
const apps: HubAppContext[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (apps.length) apps.pop()!.shutdown();
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function createMockTag(mac: string, alias: string, width = 400, height = 300) {
  return {
    mac,
    alias,
    hwType: width === 800 ? 0x36 : 0x63,
    typeName: width === 800 ? 'M3 7.5"' : 'TLSR 4.2"',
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
    rssi: -70,
    lqi: 85,
    temperature: 22,
    apHash: '',
    pending: 0,
    lastSeen: 1796300000,
  };
}

function makeNormalTextPlugin(id: string, text: string): EpaperPlugin {
  return {
    id,
    name: id,
    version: '1.0.0',
    description: 'Normal test plugin',
    globalConfigSchema: [],
    dataConfigSchema: [],
    async fetchData() {
      return { data: { text }, contentHash: text, summary: text };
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

function makePngBytes(width = 8, height = 8, rgb: [number, number, number] = [255, 0, 0]): Buffer {
  const rowBytes = width * 4;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (rowBytes + 1);
    raw[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const pxOff = rowOff + 1 + x * 4;
      const isRightHalf = x >= Math.floor(width / 2);
      raw[pxOff] = isRightHalf ? 0 : rgb[0];
      raw[pxOff + 1] = isRightHalf ? 0 : rgb[1];
      raw[pxOff + 2] = isRightHalf ? 0 : rgb[2];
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

describe('predefined-image tile & upload lifecycle', () => {
  it('validates image uploads (PNG/JPEG/GIF/SVG, dataUrl, invalid rejection)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-preimg-val-'));
    tmpDirs.push(tmpDir);

    const mockApClient = {
      fetchApStats: async () => ({
        alias: 'MOCK-AP',
        hw: 'ESP32-S3',
        online: true,
        channel: 27,
        tags: 0,
        pending: 0,
      }),
      fetchAllTags: async () => [],
      uploadRaw: async () => 'Ok',
    } as unknown as OeplApClient;

    const ctx = await createHubApp({ dataDir: tmpDir, apClient: mockApClient, skipInitialSync: true });
    apps.push(ctx);

    const pngBytes = makePngBytes(12, 8, [255, 0, 0]);
    const pngRes = await request(ctx.app)
      .post('/api/uploads/image')
      .set('Content-Type', 'image/png')
      .set('X-File-Name', 'red%20sign.png')
      .send(pngBytes)
      .expect(201);
    expect(pngRes.body.mimeType).toBe('image/png');
    expect(pngRes.body.fileName).toBe('red sign.png');
    expect(pngRes.body.imageId).toMatch(/^[0-9a-f]{32}$/);

    const getPng = await request(ctx.app).get(pngRes.body.url).expect(200);
    expect(getPng.headers['content-type']).toContain('image/png');
    expect(getPng.headers['x-content-type-options']).toBe('nosniff');

    const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
    const jpgRes = await request(ctx.app)
      .post('/api/uploads/image')
      .set('Content-Type', 'image/jpeg')
      .send(jpegHeader)
      .expect(201);
    expect(jpgRes.body.mimeType).toBe('image/jpeg');

    const gifBytes = Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\x00\x00\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;', 'binary');
    const gifRes = await request(ctx.app)
      .post('/api/uploads/image')
      .set('Content-Type', 'image/gif')
      .send(gifBytes)
      .expect(201);
    expect(gifRes.body.mimeType).toBe('image/gif');

    const svgXml = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#FF0000"/></svg>';
    const svgRes = await request(ctx.app)
      .post('/api/uploads/image')
      .send({
        fileName: 'banner.svg',
        dataUrl: `data:image/svg+xml;base64,${Buffer.from(svgXml, 'utf8').toString('base64')}`,
      })
      .expect(201);
    expect(svgRes.body.mimeType).toBe('image/svg+xml');
    const getSvg = await request(ctx.app).get(svgRes.body.url).expect(200);
    expect(getSvg.headers['content-security-policy']).toBe('sandbox');

    await request(ctx.app)
      .post('/api/uploads/image')
      .set('Content-Type', 'image/png')
      .send(Buffer.from('not a real png at all'))
      .expect(400);
  });

  it('renders uploaded image tiles inside single-tile and multi-tile layouts, supports interruption, and cleans up uploads on delete', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-preimg-flow-'));
    tmpDirs.push(tmpDir);

    const mockTags = [createMockTag('AA00000000000001', 'door-tag', 400, 300)];
    const uploads: Array<{ mac: string; payload: Uint8Array; opts: UploadRawOptions }> = [];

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
      uploadRaw: async (mac: string, payload: Uint8Array, opts: UploadRawOptions) => {
        uploads.push({ mac, payload: new Uint8Array(payload), opts });
        return 'Ok';
      },
    } as unknown as OeplApClient;

    const ctx = await createHubApp({ dataDir: tmpDir, apClient: mockApClient, skipInitialSync: true });
    apps.push(ctx);
    ctx.registry.register(makeNormalTextPlugin('norm-text', 'DOOR OPEN'));
    await request(ctx.app).post('/api/tags/sync').expect(200);

    // Bind tag to normal layout and push initial content
    await request(ctx.app)
      .post('/api/layouts')
      .send({
        id: 'norm-1',
        name: 'Normal Door',
        tree: { id: 't-norm', kind: 'tile', pluginId: 'norm-text', tileType: 'text', config: {} },
      })
      .expect(201);
    await request(ctx.app).put('/api/tags/AA00000000000001/binding').send({ layoutId: 'norm-1' }).expect(200);
    await request(ctx.app).post('/api/layouts/norm-1/run').send({}).expect(200);
    expect(uploads).toHaveLength(1);
    const normPayloadHash = ctx.db.getBindingRow('AA00000000000001')!.last_pushed_bitmap_hash!;

    // Upload a 20x10 PNG image
    const pngBytes = makePngBytes(20, 10, [255, 0, 0]);
    const upRes = await request(ctx.app)
      .post('/api/uploads/image')
      .set('Content-Type', 'image/png')
      .set('X-File-Name', 'dnd.png')
      .send(pngBytes)
      .expect(201);
    const imageId = upRes.body.imageId as string;

    // Create a multi-tile layout combining predefined-image + custom-text and bind it to a Meeting interruption
    await request(ctx.app)
      .post('/api/layouts')
      .send({
        id: 'dnd-layout',
        name: 'DND Sign',
        tree: {
          id: 'split-1',
          kind: 'split',
          direction: 'column',
          ratio: 0.75,
          first: {
            id: 't-img',
            kind: 'tile',
            pluginId: 'predefined-image',
            tileType: 'image',
            config: {
              imageId,
              imageFileName: 'dnd.png',
              fitMode: 'contain',
              background: 'white',
              dither: '0',
            },
          },
          second: {
            id: 't-caption',
            kind: 'tile',
            pluginId: 'basic-widgets',
            tileType: 'custom-text',
            config: { text: 'DO NOT DISTURB', fontSize: '16', align: 'center', color: 'auto' },
            style: { background: 'red', padding: { top: 2, right: 4, bottom: 2, left: 4 } },
          },
        },
      })
      .expect(201);

    await request(ctx.app)
      .post('/api/triggers')
      .send({ id: 'meeting-dnd', name: 'Meeting DND', priority: 20, maxActiveSec: 0 })
      .expect(201);
    await request(ctx.app)
      .put('/api/tags/AA00000000000001/binding')
      .send({
        triggerBindings: [{ triggerId: 'meeting-dnd', layoutId: 'dnd-layout', scheduleMode: 'none' }],
      })
      .expect(200);

    // Activate trigger
    await request(ctx.app)
      .post('/api/triggers/meeting-dnd/trigger')
      .send({ source: 'manual', reason: 'Meeting started' })
      .expect(200);
    expect(uploads).toHaveLength(2);

    // Clear -> restores normal content
    await request(ctx.app).delete('/api/triggers/meeting-dnd/trigger').expect(200);
    expect(uploads).toHaveLength(3);
    expect(ctx.db.getBindingRow('AA00000000000001')!.last_pushed_bitmap_hash).toBe(normPayloadHash);

    // Preview Studio single-tile preview works for both mock dnd-sample and uploaded image
    const prevSample = await request(ctx.app)
      .post('/api/preview/tile')
      .send({ pluginId: 'predefined-image', tileType: 'image', scenarioId: 'dnd-sample', width: 220, height: 160, colorMode: 'bwr' })
      .expect(200);
    expect(prevSample.body.pngDataUrl.startsWith('data:image/png;base64,')).toBe(true);

    const prevUploaded = await request(ctx.app)
      .post('/api/preview/tile')
      .send({
        pluginId: 'predefined-image',
        tileType: 'image',
        scenarioId: 'live',
        width: 220,
        height: 160,
        colorMode: 'bwr',
        config: { imageId, fitMode: 'cover', background: 'white', dither: '1' },
      })
      .expect(200);
    expect(prevUploaded.body.pngDataUrl.startsWith('data:image/png;base64,')).toBe(true);

    // Deleting layout cleans up unreferenced source upload file from disk
    expect(ctx.uploadStore.getImage(imageId)).not.toBeNull();
    await request(ctx.app).delete('/api/layouts/dnd-layout').expect(200);
    expect(ctx.uploadStore.getImage(imageId)).toBeNull();
  }, 15_000);
});
