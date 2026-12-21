import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HubDatabase, type AccessPointRow } from '../server/db.js';
import { OeplApClient } from '../server/oepl/client.js';
import { OeplApManager } from '../server/oepl/manager.js';
import { formatErrorMessage } from '../server/utils/errors.js';

const servers: http.Server[] = [];
const dbs: HubDatabase[] = [];
const tmpDirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (dbs.length > 0) dbs.pop()!.close();
  while (tmpDirs.length > 0) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

async function startTestServer(handler: http.RequestListener): Promise<string> {
  const srv = http.createServer(handler);
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind test server');
  }
  return `http://127.0.0.1:${addr.port}`;
}

function createTempDb(): HubDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epaper-hub-oepl-test-'));
  tmpDirs.push(dir);
  const db = new HubDatabase(dir);
  dbs.push(db);
  return db;
}

describe('formatErrorMessage', () => {
  it('formats plain errors and non-errors', () => {
    expect(formatErrorMessage(new Error('boom'))).toBe('boom');
    expect(formatErrorMessage('raw string')).toBe('raw string');
    expect(formatErrorMessage(42)).toBe('42');
  });

  it('includes nested cause code and message without duplicating codes', () => {
    const undErr = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
    const fetchErr = new TypeError('fetch failed', { cause: undErr });
    expect(formatErrorMessage(fetchErr)).toBe('fetch failed (UND_ERR_SOCKET: other side closed)');

    const econn = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    const fetchErr2 = new TypeError('fetch failed', { cause: econn });
    expect(formatErrorMessage(fetchErr2)).toBe('fetch failed (read ECONNRESET)');
  });

  it('extracts first inner error from AggregateError with empty message', () => {
    const inner = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:80'), { code: 'ECONNREFUSED' });
    const agg = new AggregateError([inner], '');
    const fetchErr = new TypeError('fetch failed', { cause: agg });
    expect(formatErrorMessage(fetchErr)).toBe('fetch failed (connect ECONNREFUSED 127.0.0.1:80)');
  });

  it('handles cyclic causes safely', () => {
    const a: Error & { cause?: unknown } = new Error('outer');
    const b: Error & { cause?: unknown } = new Error('inner');
    a.cause = b;
    b.cause = a;
    expect(formatErrorMessage(a)).toBe('outer (inner)');
  });
});

describe('OeplApClient serialization, Connection: close, and retries', () => {
  it('serializes 12 concurrent requests with Connection: close and max concurrency 1', async () => {
    let active = 0;
    let maxActive = 0;
    let total = 0;
    const connectionHeaders: Array<string | undefined> = [];

    const baseUrl = await startTestServer((req, res) => {
      active++;
      maxActive = Math.max(maxActive, active);
      total++;
      connectionHeaders.push(req.headers.connection);

      req.resume();
      req.on('end', () => {
        setTimeout(() => {
          active--;
          if (req.url?.startsWith('/ap_stats')) {
            const body = JSON.stringify({ alias: 'AP', hw: 'ESP32', online: true, channel: 27, tags: 1, pending: 0 });
            res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
            res.end(body);
          } else {
            const body = 'Ok, saved';
            res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(body) });
            res.end(body);
          }
        }, 10);
      });
    });

    const client = new OeplApClient(() => baseUrl, { maxRetries: 2, retryBaseDelayMs: 5 });
    const tasks = Array.from({ length: 12 }, (_, i) =>
      i % 2 === 0
        ? client.fetchApStats()
        : client.uploadRaw('AA00000000000001', new Uint8Array([1, 2, 3, 4]), {
            datatype: 49,
            lut: 1,
            rotate: 0,
            dither: 0,
            invert: false,
          })
    );

    const results = await Promise.all(tasks);
    expect(results).toHaveLength(12);
    expect(total).toBe(12);
    expect(maxActive).toBe(1);
    expect(connectionHeaders).toHaveLength(12);
    expect(connectionHeaders.every((h) => h?.toLowerCase() === 'close')).toBe(true);
  });

  it('retries transient socket resets and succeeds on the 3rd attempt', async () => {
    let attempts = 0;
    const baseUrl = await startTestServer((req, res) => {
      attempts++;
      req.resume();
      if (attempts < 3) {
        req.socket.destroy();
        return;
      }
      const body = 'Ok, saved';
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    });

    const client = new OeplApClient(() => baseUrl, { maxRetries: 2, retryBaseDelayMs: 5 });
    const res = await client.uploadRaw('AA00000000000001', new Uint8Array([1, 2, 3]), {
      datatype: 49,
      lut: 1,
      rotate: 0,
      dither: 0,
      invert: false,
    });
    expect(res).toBe('Ok, saved');
    expect(attempts).toBe(3);
  });

  it('surfaces socket cause details when retries are exhausted', async () => {
    let attempts = 0;
    const baseUrl = await startTestServer((req) => {
      attempts++;
      req.socket.destroy();
    });

    const client = new OeplApClient(() => baseUrl, { maxRetries: 2, retryBaseDelayMs: 5 });
    let caught: Error | null = null;
    try {
      await client.uploadRaw('AA00000000000001', new Uint8Array([1, 2, 3]), {
        datatype: 49,
        lut: 1,
        rotate: 0,
        dither: 0,
        invert: false,
      });
    } catch (err) {
      caught = err as Error;
    }

    expect(attempts).toBe(3);
    expect(caught).not.toBeNull();
    expect(caught!.message).toContain('fetch failed');
    expect(caught!.message).not.toBe('fetch failed');
    expect(caught!.message).toMatch(/UND_ERR_SOCKET|ECONNRESET|other side closed|socket hang up/i);
  });

  it('does not retry HTTP 400 errors', async () => {
    let attempts = 0;
    const baseUrl = await startTestServer((req, res) => {
      attempts++;
      req.resume();
      req.on('end', () => {
        const body = 'MAC not found';
        res.writeHead(400, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(body) });
        res.end(body);
      });
    });

    const client = new OeplApClient(() => baseUrl, { maxRetries: 2, retryBaseDelayMs: 5 });
    await expect(
      client.uploadRaw('AA00000000000001', new Uint8Array([1, 2, 3]), {
        datatype: 49,
        lut: 1,
        rotate: 0,
        dither: 0,
        invert: false,
      })
    ).rejects.toThrow('OEPL AP /rawupload failed (HTTP 400): MAC not found');
    expect(attempts).toBe(1);
  });

  it('does not retry TimeoutError', async () => {
    let attempts = 0;
    const timeoutFetch: typeof fetch = async () => {
      attempts++;
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    };

    const client = new OeplApClient(() => 'http://127.0.0.1:9999', {
      maxRetries: 2,
      retryBaseDelayMs: 5,
      fetchImpl: timeoutFetch,
    });
    await expect(client.fetchApStats()).rejects.toThrow('The operation was aborted due to timeout');
    expect(attempts).toBe(1);
  });
});

describe('OeplApManager sync coalescing and freshness window', () => {
  it('coalesces 12 concurrent syncAllAps calls, polls each AP sequentially, and honors maxAgeMs/invalidateClient', async () => {
    const db = createTempDb();
    let now = 1_000_000;
    let statsCalls = 0;
    let tagsCalls = 0;
    let inFlightPerAp = 0;
    let maxInFlightPerAp = 0;

    const apId = db.listAccessPoints()[0].id;
    const manager = new OeplApManager(db, {
      nowFn: () => now,
      clientFactory: (_ap: AccessPointRow) =>
        ({
          fetchApStats: async () => {
            inFlightPerAp++;
            maxInFlightPerAp = Math.max(maxInFlightPerAp, inFlightPerAp);
            statsCalls++;
            await new Promise((r) => setTimeout(r, 15));
            inFlightPerAp--;
            return { alias: 'AP', hw: 'ESP32', online: true, channel: 27, tags: 0, pending: 0, epoch: 100 };
          },
          fetchAllTags: async () => {
            inFlightPerAp++;
            maxInFlightPerAp = Math.max(maxInFlightPerAp, inFlightPerAp);
            tagsCalls++;
            await new Promise((r) => setTimeout(r, 15));
            inFlightPerAp--;
            return [];
          },
        }) as unknown as OeplApClient,
    });

    await Promise.all(Array.from({ length: 12 }, () => manager.syncAllAps({ maxAgeMs: 8_000 })));
    expect(statsCalls).toBe(1);
    expect(tagsCalls).toBe(1);
    expect(maxInFlightPerAp).toBe(1);

    // Within 8s freshness window: no new poll
    now += 4_000;
    await manager.syncAllAps({ maxAgeMs: 8_000 });
    expect(statsCalls).toBe(1);
    expect(tagsCalls).toBe(1);

    // Past 8s freshness window: polls again
    now += 5_000;
    await manager.syncAllAps({ maxAgeMs: 8_000 });
    expect(statsCalls).toBe(2);
    expect(tagsCalls).toBe(2);

    // maxAgeMs: 0 (default) always polls immediately
    await manager.syncAllAps();
    expect(statsCalls).toBe(3);
    expect(tagsCalls).toBe(3);

    // invalidateClient clears freshness cache
    await manager.syncAllAps({ maxAgeMs: 8_000 });
    expect(statsCalls).toBe(3);
    manager.invalidateClient(apId);
    await manager.syncAllAps({ maxAgeMs: 8_000 });
    expect(statsCalls).toBe(4);
    expect(tagsCalls).toBe(4);
  });
});
