import crypto from 'node:crypto';
import type { PluginFetchResult } from '../plugins/sdk.js';

function canonicalizeValue(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.map(canonicalizeValue);
  }
  if (val && typeof val === 'object') {
    const rec = val as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(rec).sort()) {
      const v = rec[key];
      if (v !== undefined) {
        out[key] = canonicalizeValue(v);
      }
    }
    return out;
  }
  return val;
}

export function canonicalizeDataConfig(config: Record<string, unknown>): string {
  return JSON.stringify(canonicalizeValue(config));
}

export function computeDataConfigHash(pluginId: string, effectiveDataConfig: Record<string, unknown>): string {
  const payload = `${pluginId}:${canonicalizeDataConfig(effectiveDataConfig)}`;
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

interface CacheEntry<T = unknown> {
  pluginId: string;
  result: PluginFetchResult<T>;
  expiresAt: number;
}

/**
 * System-wide RPC deduplication & short-TTL cache (default 15s).
 * Deduplicates BOTH concurrent in-flight requests and sequential calls across all layouts,
 * scheduled jobs, triggers, single-tag pushes, and live previews.
 */
export class PluginFetchCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<PluginFetchResult<unknown>>>();

  constructor(
    private readonly ttlMs = 15_000,
    private readonly nowFn: () => number = () => Date.now()
  ) {}

  computeKey(pluginId: string, effectiveDataConfig: Record<string, unknown>): string {
    return `${pluginId}:${canonicalizeDataConfig(effectiveDataConfig)}`;
  }

  async getOrFetch<T>(
    pluginId: string,
    effectiveDataConfig: Record<string, unknown>,
    fetcher: () => Promise<PluginFetchResult<T>>,
    opts?: { bypassCache?: boolean }
  ): Promise<{ result: PluginFetchResult<T>; fromCache: boolean }> {
    const key = this.computeKey(pluginId, effectiveDataConfig);
    const now = this.nowFn();

    if (!opts?.bypassCache) {
      const existing = this.entries.get(key);
      if (existing && existing.expiresAt > now) {
        return { result: existing.result as PluginFetchResult<T>, fromCache: true };
      }
      if (existing) {
        this.entries.delete(key);
      }
    }

    const pending = this.inFlight.get(key);
    if (pending) {
      const res = (await pending) as PluginFetchResult<T>;
      return { result: res, fromCache: true };
    }

    const run = (async () => {
      const res = await fetcher();
      this.entries.set(key, {
        pluginId,
        result: res,
        expiresAt: this.nowFn() + this.ttlMs,
      });
      return res;
    })();

    this.inFlight.set(key, run);
    try {
      const result = await run;
      return { result, fromCache: false };
    } finally {
      if (this.inFlight.get(key) === run) {
        this.inFlight.delete(key);
      }
    }
  }

  invalidatePlugin(pluginId: string): void {
    for (const [k, entry] of this.entries.entries()) {
      if (entry.pluginId === pluginId) {
        this.entries.delete(k);
      }
    }
    for (const k of this.inFlight.keys()) {
      if (k.startsWith(`${pluginId}:`)) {
        this.inFlight.delete(k);
      }
    }
  }

  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
  }
}
