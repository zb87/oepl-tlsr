import { formatErrorMessage } from '../utils/errors.js';

export interface ApTagTypeInfo {
  name: string;
  w: number;
  h: number;
  rot: number;
  bpp: number;
  color: string;
}

export interface ApRawTagRecord {
  mac: string;
  hash: string;
  lastseen: number;
  pending: number;
  alias: string;
  LQI: number;
  RSSI: number;
  temperature: number;
  batteryMv: number;
  hwType: number;
  capabilities: number;
  rotate: number;
  lut: number;
  invert: number;
  pullIntervalSec?: number;
  effectivePullSec?: number;
}

export interface ApSyncedTag {
  mac: string;
  alias: string;
  hwType: number;
  typeName: string;
  width: number;
  height: number;
  hwColor: string;
  bpp: number;
  bufRot: number;
  capabilities: number;
  apRotate: number;
  apLut: number;
  apInvert: boolean;
  pullIntervalSec: number;
  effectivePullSec: number;
  batteryMv: number;
  rssi: number;
  lqi: number;
  temperature: number;
  apHash: string;
  pending: number;
  lastSeen: number;
}

export interface ApStatsResponse {
  alias: string;
  hw: string;
  online: boolean;
  channel: number;
  tags: number;
  pending: number;
  epoch?: number;
  psram_free_kb?: number;
  spiffs_free_kb?: number;
}

export interface UploadRawOptions {
  datatype: number;
  lut: number;
  rotate: number;
  dither: number;
  invert: boolean;
  ttl?: number;
  contentmode?: number;
  persist?: boolean;
}

export interface OeplApClientOptions {
  maxRetries?: number;
  retryBaseDelayMs?: number;
  fetchImpl?: typeof fetch;
}

class OeplHttpStatusError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'OeplHttpStatusError';
  }
}

function isRetryableTransportError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  if (
    err instanceof OeplHttpStatusError ||
    err instanceof SyntaxError ||
    err.name === 'TimeoutError' ||
    err.name === 'AbortError'
  ) {
    return false;
  }
  return true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class OeplApClient {
  private cachedTypes: Record<string, ApTagTypeInfo> | null = null;
  private cachedTypesAt = 0;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly fetchImpl: typeof fetch;
  private requestQueue: Promise<void> = Promise.resolve();

  constructor(
    private getBaseUrl: () => string,
    opts?: OeplApClientOptions
  ) {
    this.maxRetries = Math.max(0, Math.floor(opts?.maxRetries ?? 2));
    this.retryBaseDelayMs = Math.max(0, opts?.retryBaseDelayMs ?? 250);
    this.fetchImpl = opts?.fetchImpl ?? globalThis.fetch;
  }

  private executeSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.requestQueue.then(async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await fn();
        } catch (err) {
          if (attempt < this.maxRetries && isRetryableTransportError(err)) {
            const delayMs = this.retryBaseDelayMs * (attempt + 1);
            if (delayMs > 0) {
              await sleep(delayMs);
            }
            continue;
          }
          if (err instanceof OeplHttpStatusError) {
            throw err;
          }
          const formatted = formatErrorMessage(err);
          if (!(err instanceof Error) || formatted !== err.message) {
            throw new Error(formatted, { cause: err });
          }
          throw err;
        }
      }
    });
    this.requestQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async fetchJson<T>(path: string, timeoutMs = 8000): Promise<T> {
    return this.executeSerialized(async () => {
      const base = this.getBaseUrl().replace(/\/+$/, '');
      const res = await this.fetchImpl(`${base}${path}`, {
        headers: {
          Connection: 'close',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new OeplHttpStatusError(res.status, `OEPL AP ${path} failed: HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    });
  }

  async fetchApStats(): Promise<ApStatsResponse> {
    return this.fetchJson<ApStatsResponse>('/ap_stats', 5000);
  }

  async fetchTagTypes(force = false): Promise<Record<string, ApTagTypeInfo>> {
    if (!force && this.cachedTypes && Date.now() - this.cachedTypesAt < 10 * 60 * 1000) {
      return this.cachedTypes;
    }
    const types = await this.fetchJson<Record<string, ApTagTypeInfo>>('/tag_types', 6000);
    this.cachedTypes = types;
    this.cachedTypesAt = Date.now();
    return types;
  }

  async fetchAllTags(): Promise<ApSyncedTag[]> {
    const types = await this.fetchTagTypes();
    const rawTags: ApRawTagRecord[] = [];
    let pos = 0;
    const seen = new Set<string>();

    for (let page = 0; page < 32; page++) {
      const qs = pos > 0 ? `/get_db?pos=${pos}` : '/get_db';
      const data = await this.fetchJson<{ tags?: ApRawTagRecord[]; continu?: number }>(qs, 8000);
      const batch = data.tags ?? [];
      for (const t of batch) {
        const mac = t.mac.toUpperCase();
        if (!seen.has(mac)) {
          seen.add(mac);
          rawTags.push(t);
        }
      }
      const next = Number(data.continu ?? 0);
      if (!next || next <= pos || batch.length === 0) {
        break;
      }
      pos = next;
    }

    return rawTags.map((t) => {
      const ti = types[String(t.hwType)] ?? {
        name: `Type 0x${t.hwType.toString(16).toUpperCase()}`,
        w: 296,
        h: 128,
        rot: 0,
        bpp: 2,
        color: 'BWR',
      };
      return {
        mac: t.mac.toUpperCase(),
        alias: t.alias || '',
        hwType: t.hwType,
        typeName: ti.name,
        width: ti.w,
        height: ti.h,
        hwColor: ti.color,
        bpp: ti.bpp,
        bufRot: ti.rot,
        capabilities: t.capabilities ?? 0,
        apRotate: t.rotate ?? 0,
        apLut: t.lut ?? 0,
        apInvert: Boolean(t.invert),
        pullIntervalSec: Number(t.pullIntervalSec ?? 0),
        effectivePullSec: Number(t.effectivePullSec ?? 40),
        batteryMv: t.batteryMv ?? 0,
        rssi: t.RSSI ?? 0,
        lqi: t.LQI ?? 0,
        temperature: t.temperature ?? 0,
        apHash: (t.hash || '').toLowerCase(),
        pending: t.pending ?? 0,
        lastSeen: t.lastseen ?? 0,
      };
    });
  }

  async uploadRaw(mac: string, payload: Uint8Array, opts: UploadRawOptions): Promise<string> {
    const base = this.getBaseUrl().replace(/\/+$/, '');
    const params = new URLSearchParams({
      mac: mac.toUpperCase(),
      datatype: String(opts.datatype),
      lut: String(opts.lut),
      rotate: String(opts.rotate),
      invert: opts.invert ? '1' : '0',
      dither: String(opts.dither),
      ttl: String(opts.ttl ?? 10),
      contentmode: String(opts.contentmode ?? 25),
    });
    if (opts.persist === false) {
      params.set('persist', '0');
    }

    return this.executeSerialized(async () => {
      const res = await this.fetchImpl(`${base}/rawupload?${params.toString()}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          Connection: 'close',
        },
        body: Buffer.from(payload),
        signal: AbortSignal.timeout(15000),
      });
      const text = await res.text();
      if (!res.ok) {
        throw new OeplHttpStatusError(
          res.status,
          `OEPL AP /rawupload failed (HTTP ${res.status}): ${text}`
        );
      }
      return text;
    });
  }

  async saveTagConfig(mac: string, params: { pullIntervalSec?: number }): Promise<string> {
    const base = this.getBaseUrl().replace(/\/+$/, '');
    const body = new URLSearchParams({ mac: mac.toUpperCase() });
    if (params.pullIntervalSec !== undefined) {
      body.set('pullinterval', String(Math.max(0, Math.min(86400, Math.round(params.pullIntervalSec)))));
    }
    return this.executeSerialized(async () => {
      const res = await this.fetchImpl(`${base}/save_cfg`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Connection: 'close',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(8000),
      });
      const text = await res.text();
      if (!res.ok) {
        throw new OeplHttpStatusError(
          res.status,
          `OEPL AP /save_cfg failed (HTTP ${res.status}): ${text}`
        );
      }
      return text;
    });
  }
}
