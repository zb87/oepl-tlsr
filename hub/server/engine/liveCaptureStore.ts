import crypto from 'node:crypto';
import type { HubDatabase } from '../db.js';
import type { EpaperPlugin, PluginContext, PluginFetchResult } from '../plugins/sdk.js';

export const MAX_CUSTOM_MOCK_BYTES = 2 * 1024 * 1024; // 2 MB
export const CUSTOM_MOCK_ID_PATTERN = /^custom:[a-f0-9]+$/;

export interface LiveCaptureEntry {
  captureId: string;
  pluginId: string;
  fetched: PluginFetchResult<unknown>;
  sanitizedSourceConfig: Record<string, unknown>;
  capturedAt: string;
  expiresAtMs: number;
}

/**
 * Strips any config keys marked `secret: true` in the plugin's global or data schemas
 * so credentials are never persisted into saved mock metadata.
 */
export function scrubPluginSecrets(
  plugin: Pick<EpaperPlugin, 'globalConfigSchema' | 'dataConfigSchema'>,
  config?: Record<string, unknown>
): Record<string, unknown> {
  const secretKeys = new Set<string>();
  for (const field of [...plugin.globalConfigSchema, ...plugin.dataConfigSchema]) {
    if (field.type === 'string' && field.secret) {
      secretKeys.add(field.key);
    }
  }
  const out: Record<string, unknown> = {};
  if (!config || typeof config !== 'object') return out;
  for (const [k, v] of Object.entries(config)) {
    if (secretKeys.has(k)) continue;
    if (/password|secret|token|apikey|api_key/i.test(k)) continue;
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/**
 * Applies plugin-specific snapshot sanitization/freezing (if provided) and ensures
 * plain-object snapshots are tagged with `isMock: true` and JSON-cloned.
 */
export function preparePluginMockData(
  plugin: EpaperPlugin,
  rawData: unknown,
  ctx: { now: Date; timezone: string }
): { data: unknown; dataJson: string; bytes: number } {
  let prepared: unknown = rawData;
  if (typeof plugin.prepareMockSnapshot === 'function') {
    prepared = plugin.prepareMockSnapshot(rawData as never, ctx);
  } else if (prepared && typeof prepared === 'object' && !Array.isArray(prepared)) {
    prepared = { ...(prepared as Record<string, unknown>), isMock: true };
  }

  let dataJson: string;
  try {
    dataJson = JSON.stringify(prepared);
  } catch {
    throw new Error('Live data cannot be serialized as JSON mock snapshot');
  }
  if (dataJson === undefined) {
    throw new Error('Live data is empty and cannot be saved as a mock snapshot');
  }

  const bytes = Buffer.byteLength(dataJson, 'utf8');
  if (bytes > MAX_CUSTOM_MOCK_BYTES) {
    const mb = (bytes / (1024 * 1024)).toFixed(2);
    throw new Error(`Live snapshot is too large to save (${mb} MB; limit is 2.00 MB)`);
  }

  return { data: JSON.parse(dataJson), dataJson, bytes };
}

/**
 * Resolves either a built-in plugin mock scenario or a persisted user custom mock from SQLite.
 */
export async function resolveMockScenarioData(
  plugin: EpaperPlugin,
  scenarioId: string,
  effectiveDataCfg: Record<string, unknown>,
  ctx: PluginContext,
  db: HubDatabase
): Promise<PluginFetchResult<unknown> | null> {
  let resolved: PluginFetchResult<unknown> | null = null;
  const builtin = plugin.mockScenarios?.find((m) => m.id === scenarioId);
  if (builtin) {
    resolved = await builtin.getData(effectiveDataCfg, ctx);
  } else if (CUSTOM_MOCK_ID_PATTERN.test(scenarioId)) {
    const row = db.getPluginCustomMock(plugin.id, scenarioId);
    if (row) {
      try {
        const data = JSON.parse(row.data_json);
        resolved = {
          data,
          contentHash: row.content_hash,
          summary: row.summary || `Saved mock: ${row.label}`,
        };
      } catch {
        resolved = null;
      }
    }
  }

  if (resolved && typeof plugin.mergeLiveFallbackForMock === 'function') {
    const mergedData = await plugin.mergeLiveFallbackForMock(
      resolved.data as never,
      effectiveDataCfg as never,
      ctx
    );
    resolved = { ...resolved, data: mergedData };
  }

  return resolved;
}

/**
 * Bounded in-memory LRU cache of recent live tile preview fetches so "Save as Mock"
 * saves the exact WYSIWYG live data currently rendered in Preview Studio.
 */
export class LiveCaptureStore {
  private readonly entries = new Map<string, LiveCaptureEntry>();

  constructor(
    private readonly maxEntries = 64,
    private readonly ttlMs = 30 * 60_000,
    private readonly maxEntryBytes = MAX_CUSTOM_MOCK_BYTES * 2,
    private readonly nowFn: () => number = () => Date.now()
  ) {}

  record(params: {
    plugin: EpaperPlugin;
    fetched: PluginFetchResult<unknown>;
    effectiveDataConfig: Record<string, unknown>;
  }): string | undefined {
    const { plugin, fetched, effectiveDataConfig } = params;
    if (plugin.allowCustomMocks === false) return undefined;

    // Quick byte-size guard to bound heap usage (e.g. giant unfiltered payloads)
    let approxBytes = 0;
    try {
      const serialized = JSON.stringify(fetched.data);
      if (serialized === undefined) return undefined;
      approxBytes = Buffer.byteLength(serialized, 'utf8');
    } catch {
      return undefined;
    }
    if (approxBytes > this.maxEntryBytes) return undefined;

    this.pruneExpired();
    const captureId = crypto.randomBytes(12).toString('hex');
    const nowMs = this.nowFn();
    const entry: LiveCaptureEntry = {
      captureId,
      pluginId: plugin.id,
      fetched: {
        data: fetched.data,
        contentHash: fetched.contentHash,
        summary: fetched.summary,
      },
      sanitizedSourceConfig: scrubPluginSecrets(plugin, effectiveDataConfig),
      capturedAt: new Date(nowMs).toISOString(),
      expiresAtMs: nowMs + this.ttlMs,
    };

    this.entries.set(captureId, entry);
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
    return captureId;
  }

  get(captureId: string, expectedPluginId?: string): LiveCaptureEntry | null {
    const trimmed = captureId.trim();
    if (!trimmed) return null;
    const entry = this.entries.get(trimmed);
    if (!entry) return null;
    if (entry.expiresAtMs <= this.nowFn()) {
      this.entries.delete(trimmed);
      return null;
    }
    if (expectedPluginId && entry.pluginId !== expectedPluginId) {
      return null;
    }
    // Refresh LRU position
    this.entries.delete(trimmed);
    this.entries.set(trimmed, entry);
    return entry;
  }

  clear(): void {
    this.entries.clear();
  }

  private pruneExpired(): void {
    const nowMs = this.nowFn();
    for (const [k, v] of this.entries.entries()) {
      if (v.expiresAtMs <= nowMs) {
        this.entries.delete(k);
      }
    }
  }
}
