import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  collectTileNodes,
  normalizeLayoutCanvas,
  normalizeLayoutNode,
  normalizeLayoutStyle,
} from '../shared/layoutTree.js';
import type {
  AccessPointDto,
  AppSettingsDto,
  ColorOverride,
  ColorVariant,
  DisplayBindingDto,
  DitherMode,
  ImageBlobMetaDto,
  ImageHistoryItemDto,
  LayoutCanvasSpec,
  LayoutColorModeOverride,
  LayoutDisplayOverride,
  LayoutDisplayedContentDto,
  LayoutDto,
  LayoutLatestPreviewDto,
  LayoutLutOverride,
  LayoutNode,
  LayoutStyle,
  LayoutVersionDto,
  MockScenarioMeta,
  PluginLookupItem,
  PluginRecentPlaceDto,
  Rotation,
  RunDisplayDetailDto,
  RunHistoryDto,
  ScheduleConfig,
  SelectiveRefreshMode,
  TagTriggerBindingDto,
  TriggerDto,
  TriggerHaCondition,
  TriggerHaOperator,
  TriggerHaRule,
  TriggerScheduleMode,
  TriggerSource,
} from '../shared/types.js';
import {
  DEFAULT_AP_UI_URL,
  DEFAULT_OEPL_APS_JSON,
  DEFAULT_OEPL_AP_URL,
  DEFAULT_TIMEZONE,
} from './config.js';
import type { ApSyncedTag } from './oepl/client.js';
import { DEFAULT_LAYOUT_PRESETS } from './defaultLayouts.js';

export interface PluginCustomMockRow {
  id: string;
  plugin_id: string;
  label: string;
  data_json: string;
  content_hash: string;
  summary: string;
  source_config_json: string;
  created_at: string;
  updated_at: string;
}

export interface LayoutRow {
  id: string;
  name: string;
  version: number;
  canvas_json: string;
  style_json: string;
  tree_json: string;
  display_override_json: string;
  tile_cache_json: string;
  last_run_at: string | null;
  last_content_hash: string | null;
  last_summary: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface LayoutVersionRow {
  layout_id: string;
  version: number;
  name: string;
  canvas_json: string;
  style_json: string;
  tree_json: string;
  display_override_json: string;
  restored_from_version: number | null;
  created_at: string;
}

export interface TileCacheEntry {
  dataConfigHash: string;
  pluginId: string;
  data: unknown;
  contentHash: string;
  summary?: string;
  fetchedAt: string;
}

export interface TriggerRow {
  id: string;
  name: string;
  description: string;
  priority: number;
  max_active_sec: number;
  ha_rule_json: string | null;
  active: number;
  source: TriggerSource;
  reason: string | null;
  activated_at: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AccessPointRow {
  id: string;
  name: string;
  base_url: string;
  ui_url: string;
  enabled: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface ApTagObservationRow {
  ap_id: string;
  mac: string;
  alias: string;
  hw_type: number;
  type_name: string;
  width: number;
  height: number;
  hw_color: string;
  bpp: number;
  buf_rot: number;
  capabilities: number;
  ap_rotate: number;
  ap_lut: number;
  ap_invert: number;
  pull_interval_sec: number;
  effective_pull_sec: number;
  battery_mv: number;
  rssi: number;
  lqi: number;
  temperature: number;
  ap_hash: string;
  pending: number;
  last_seen: number;
  ap_epoch: number;
  estimated_last_seen_ms: number;
  synced_at: string;
}

export interface TagTriggerStateRow {
  mac: string;
  active_trigger_ids_json: string;
  effective_layout_id: string | null;
  effective_settings_hash: string | null;
  last_pushed_ap_id: string | null;
  last_pushed_content_hash: string | null;
  last_pushed_bitmap_hash: string | null;
  last_pushed_at: string | null;
  last_push_bytes: number | null;
  last_push_format: string | null;
  pre_trigger_blob_hash: string | null;
  pre_trigger_pull_interval_sec: number | null;
  trigger_interval_applied: number;
}

export function normalizeMac(mac: string): string {
  return mac.trim().toUpperCase();
}

export function normalizeApUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid AP URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`AP URL must use http:// or https://: ${rawUrl}`);
  }
  return trimmed;
}

export function computeEstimatedLastSeenMs(lastSeen: number, apEpoch: number, syncedAtMs: number): number {
  if (lastSeen > 0 && apEpoch >= lastSeen) {
    const ageSec = apEpoch - lastSeen;
    return Math.max(0, syncedAtMs - ageSec * 1000);
  }
  if (lastSeen > 1_600_000_000) {
    return lastSeen * 1000;
  }
  return 0;
}

export function normalizeColorMode(raw: unknown): ColorOverride {
  return raw === 'bwr' || raw === 'bw' ? raw : 'inherit';
}

export function normalizeLut(raw: unknown, fallback = 1): number {
  if (raw !== undefined && raw !== null && raw !== '' && raw !== 'inherit' && raw !== 'auto') {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) {
      return Math.max(0, Math.min(4, Math.round(n)));
    }
  }
  return fallback;
}

export function normalizeRotation(raw: unknown, fallback: Rotation = 0): Rotation {
  const n = Number(raw);
  if (n === 0 || n === 1 || n === 2 || n === 3) return n;
  return fallback;
}

export function normalizeDither(raw: unknown, fallback: DitherMode = 0): DitherMode {
  const n = Number(raw);
  if (n === 0 || n === 1 || n === 2) return n;
  return fallback;
}

export function normalizeCheckinIntervalSec(raw: unknown, fallback = -1): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const r = Math.round(n);
  if (r < 0) return -1;
  if (r === 0) return 0;
  if (r < 5) return 5;
  return Math.min(86400, r);
}

export function normalizeSelectiveMode(raw: unknown): SelectiveRefreshMode {
  return raw === 'full_only' ? 'full_only' : 'auto';
}

export function normalizeSelectiveFullInterval(raw: unknown, fallback = 10): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(200, Math.round(n)));
}

function normalizeColorModeOverride(raw: unknown): LayoutColorModeOverride {
  return normalizeColorMode(raw);
}

function normalizeLutOverride(raw: unknown): LayoutLutOverride {
  return normalizeLut(raw, 1);
}

export function normalizeDisplayOverride(
  raw?: Partial<LayoutDisplayOverride> | null
): LayoutDisplayOverride {
  return {
    colorMode: normalizeColorModeOverride(raw?.colorMode),
    lut: normalizeLutOverride(raw?.lut),
  };
}

export const DEFAULT_TAG_SCHEDULE: ScheduleConfig = {
  mode: 'daily_times',
  times: ['00:05', '06:05', '12:05', '18:05'],
  timezone: DEFAULT_TIMEZONE,
};

export function normalizeScheduleConfig(
  raw: unknown,
  defaultTz = DEFAULT_TIMEZONE,
  fallback: ScheduleConfig = DEFAULT_TAG_SCHEDULE
): ScheduleConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback, timezone: fallback.timezone || defaultTz };
  }
  const obj = raw as Record<string, unknown>;
  const tz = typeof obj.timezone === 'string' && obj.timezone.trim() ? obj.timezone.trim() : (fallback.timezone || defaultTz);

  if (obj.mode === 'interval') {
    const everyMinutes = Math.max(1, Math.min(1440, Math.round(Number(obj.everyMinutes) || 15)));
    const activeFrom = typeof obj.activeFrom === 'string' && obj.activeFrom.trim() ? obj.activeFrom.trim() : undefined;
    const activeTo = typeof obj.activeTo === 'string' && obj.activeTo.trim() ? obj.activeTo.trim() : undefined;
    return { mode: 'interval', everyMinutes, ...(activeFrom ? { activeFrom } : {}), ...(activeTo ? { activeTo } : {}), timezone: tz };
  }
  if (obj.mode === 'cron') {
    const expr = typeof obj.expression === 'string' && obj.expression.trim() ? obj.expression.trim() : '5 0,6,12,18 * * *';
    return { mode: 'cron', expression: expr, timezone: tz };
  }
  if (obj.mode === 'daily_times') {
    const times = Array.isArray(obj.times)
      ? Array.from(new Set(obj.times.filter((x): x is string => typeof x === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(x.trim())).map((x) => x.trim()))).sort()
      : ['00:05', '06:05', '12:05', '18:05'];
    return { mode: 'daily_times', times, timezone: tz };
  }
  return { ...fallback, timezone: tz };
}

export function normalizeLivePushCooldownSec(raw: unknown, fallback = 60): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(5, Math.min(3600, Math.round(n)));
}

const VALID_HA_OPS = new Set<TriggerHaOperator>([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'in',
]);

export function normalizeTriggerHaRule(raw: unknown): TriggerHaRule | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawConditions = Array.isArray(obj.conditions) ? obj.conditions : [];
  const conditions: TriggerHaCondition[] = [];
  for (const item of rawConditions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const c = item as Record<string, unknown>;
    const entityId = typeof c.entityId === 'string' ? c.entityId.trim() : '';
    if (!entityId) continue;
    const operator = VALID_HA_OPS.has(c.operator as TriggerHaOperator)
      ? (c.operator as TriggerHaOperator)
      : 'eq';
    const attribute =
      typeof c.attribute === 'string' && c.attribute.trim() ? c.attribute.trim() : undefined;
    const value = c.value === undefined || c.value === null ? '' : String(c.value);
    conditions.push({
      entityId,
      ...(attribute ? { attribute } : {}),
      operator,
      value,
    });
  }
  const forSecondsRaw = Number(obj.forSeconds);
  const forSeconds =
    Number.isFinite(forSecondsRaw) && forSecondsRaw > 0 ? Math.min(86400, Math.round(forSecondsRaw)) : 0;
  const clearForSecondsRaw = Number(obj.clearForSeconds);
  const clearForSeconds =
    Number.isFinite(clearForSecondsRaw) && clearForSecondsRaw > 0
      ? Math.min(86400, Math.round(clearForSecondsRaw))
      : 0;
  return {
    enabled: Boolean(obj.enabled),
    match: obj.match === 'any' ? 'any' : 'all',
    conditions,
    forSeconds,
    clearForSeconds,
  };
}

export function normalizeTagTriggerBindings(
  raw: unknown,
  defaultTz = DEFAULT_TIMEZONE
): TagTriggerBindingDto[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: TagTriggerBindingDto[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const triggerIdRaw =
      typeof obj.triggerId === 'string'
        ? obj.triggerId
        : typeof obj.interruptionId === 'string'
          ? obj.interruptionId
          : '';
    const triggerId = triggerIdRaw.trim();
    if (!triggerId || seen.has(triggerId)) continue;
    seen.add(triggerId);

    const layoutId =
      typeof obj.layoutId === 'string' && obj.layoutId.trim() ? obj.layoutId.trim() : null;

    let scheduleMode: TriggerScheduleMode = 'inherit';
    let schedule: ScheduleConfig | null = null;
    if (obj.scheduleMode === 'none' || obj.scheduleMode === 'custom' || obj.scheduleMode === 'inherit') {
      scheduleMode = obj.scheduleMode;
      if (scheduleMode === 'custom' && obj.schedule && typeof obj.schedule === 'object') {
        schedule = normalizeScheduleConfig(obj.schedule, defaultTz, {
          mode: 'interval',
          everyMinutes: 5,
          timezone: defaultTz,
        });
      } else if (scheduleMode === 'custom') {
        schedule = { mode: 'interval', everyMinutes: 5, timezone: defaultTz };
      }
    } else if ('refreshSchedule' in obj) {
      // Legacy interruption binding migration
      if (obj.refreshSchedule && typeof obj.refreshSchedule === 'object') {
        scheduleMode = 'custom';
        schedule = normalizeScheduleConfig(obj.refreshSchedule, defaultTz, {
          mode: 'interval',
          everyMinutes: 5,
          timezone: defaultTz,
        });
      } else {
        scheduleMode = 'none';
        schedule = null;
      }
    }

    const colorMode = normalizeColorMode(obj.colorMode);
    const rotate: Rotation | null =
      obj.rotate === null || obj.rotate === undefined || obj.rotate === ''
        ? null
        : [0, 1, 2, 3].includes(Number(obj.rotate))
          ? (Number(obj.rotate) as Rotation)
          : null;
    const lut: number | null =
      obj.lut === null || obj.lut === undefined || obj.lut === ''
        ? null
        : Number.isFinite(Number(obj.lut)) && Number(obj.lut) >= 0
          ? Math.max(0, Math.min(4, Math.round(Number(obj.lut))))
          : null;
    const dither: DitherMode | null =
      obj.dither === null || obj.dither === undefined || obj.dither === ''
        ? null
        : [0, 1, 2].includes(Number(obj.dither))
          ? (Number(obj.dither) as DitherMode)
          : null;
    const invert: boolean | null =
      typeof obj.invert === 'boolean' ? obj.invert : null;
    const rawCi = normalizeCheckinIntervalSec(obj.checkinIntervalSec, -1);
    const checkinIntervalSec: number | null = rawCi < 0 ? null : rawCi;
    const livePushEnabled: boolean | null =
      typeof obj.livePushEnabled === 'boolean' ? obj.livePushEnabled : null;
    const livePushCooldownSec: number | null =
      obj.livePushCooldownSec === null || obj.livePushCooldownSec === undefined || obj.livePushCooldownSec === ''
        ? null
        : normalizeLivePushCooldownSec(obj.livePushCooldownSec, 60);

    out.push({
      triggerId,
      layoutId,
      scheduleMode,
      schedule,
      colorMode,
      rotate,
      lut,
      dither,
      invert,
      checkinIntervalSec,
      livePushEnabled,
      livePushCooldownSec,
    });
  }
  return out;
}

export function triggerBindingHasAnyOverride(b: TagTriggerBindingDto): boolean {
  return Boolean(
    b.layoutId ||
      b.scheduleMode !== 'inherit' ||
      b.colorMode !== 'inherit' ||
      b.rotate !== null ||
      b.lut !== null ||
      b.dither !== null ||
      b.invert !== null ||
      (b.checkinIntervalSec !== null && b.checkinIntervalSec >= 0) ||
      b.livePushEnabled !== null ||
      b.livePushCooldownSec !== null
  );
}

export interface BindingRow {
  mac: string;
  layout_id: string | null;
  enabled: number;
  schedule_json: string;
  trigger_bindings_json: string;
  color_mode: ColorOverride;
  rotate: Rotation;
  lut: number;
  dither: DitherMode;
  invert: number;
  checkin_interval_sec: number;
  selective_mode: SelectiveRefreshMode;
  selective_full_interval: number;
  live_push_enabled: number;
  live_push_cooldown_sec: number;
  pinned_ap_id: string | null;
  last_pushed_ap_id: string | null;
  settings_hash: string | null;
  last_pushed_content_hash: string | null;
  last_pushed_bitmap_hash: string | null;
  last_pushed_at: string | null;
  last_push_bytes: number | null;
  last_push_format: string | null;
  last_push_error: string | null;
  updated_at: string;
}

export interface TagCacheRow {
  mac: string;
  alias: string;
  hw_type: number;
  type_name: string;
  width: number;
  height: number;
  hw_color: string;
  bpp: number;
  buf_rot: number;
  capabilities: number;
  ap_rotate: number;
  ap_lut: number;
  ap_invert: number;
  pull_interval_sec: number;
  effective_pull_sec: number;
  battery_mv: number;
  rssi: number;
  lqi: number;
  temperature: number;
  ap_hash: string;
  pending: number;
  last_seen: number;
  synced_at: string;
  active_ap_id: string | null;
}

export interface ImageBlobRow {
  payload_hash: string;
  datatype: number;
  format_label: string;
  payload_bytes: number;
  raw_bytes: number;
  width: number;
  height: number;
  color_mode: ColorVariant;
  rotate: Rotation;
  dither: DitherMode;
  invert: number;
  plugin_id: string;
  content_hash: string;
  bin_path: string;
  png_path: string;
  created_at: string;
}

export function computeBindingSettingsHash(b: {
  layoutId: string | null;
  colorMode: ColorOverride;
  rotate: Rotation;
  lut: number;
  dither: DitherMode;
  invert: boolean;
}): string {
  const canonical = JSON.stringify({
    layoutId: b.layoutId,
    colorMode: b.colorMode,
    rotate: b.rotate,
    lut: b.lut,
    dither: b.dither,
    invert: b.invert,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export class HubDatabase {
  public readonly db: DatabaseSync;
  public readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    const dbPath = path.join(this.dataDir, 'epaper-hub.db');
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.seedDefaults();
  }

  private hasTable(name: string): boolean {
    const row = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name) as { name: string } | undefined;
    return Boolean(row);
  }

  private migrate(): void {
    // Start Clean: if upgrading from legacy plugin_instances schema, drop legacy business tables
    // while keeping APs, tag observations/cache, app_settings, and image_blobs intact.
    if (this.hasTable('plugin_instances') && !this.hasTable('layouts')) {
      this.db.exec(`
        DROP TABLE IF EXISTS tag_interruption_state;
        DROP TABLE IF EXISTS active_interruptions;
        DROP TABLE IF EXISTS run_history;
        DROP TABLE IF EXISTS display_image_history;
        DROP TABLE IF EXISTS display_bindings;
        DROP TABLE IF EXISTS plugin_instances;
      `);
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS plugin_settings (
        plugin_id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS plugin_recent_places (
        plugin_id TEXT NOT NULL,
        field_key TEXT NOT NULL,
        value TEXT NOT NULL,
        label TEXT NOT NULL,
        subtitle TEXT NOT NULL DEFAULT '',
        badge TEXT NOT NULL DEFAULT '',
        meta_json TEXT NOT NULL DEFAULT '{}',
        used_at TEXT NOT NULL,
        PRIMARY KEY (plugin_id, field_key, value)
      );

      CREATE INDEX IF NOT EXISTS idx_plugin_recent_places_order
        ON plugin_recent_places (plugin_id, field_key, used_at DESC);

      CREATE TABLE IF NOT EXISTS plugin_custom_mocks (
        id TEXT NOT NULL,
        plugin_id TEXT NOT NULL,
        label TEXT NOT NULL,
        data_json TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        source_config_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (plugin_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_plugin_custom_mocks_plugin
        ON plugin_custom_mocks (plugin_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS layouts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        canvas_json TEXT NOT NULL,
        style_json TEXT NOT NULL,
        tree_json TEXT NOT NULL,
        display_override_json TEXT NOT NULL DEFAULT '{}',
        tile_cache_json TEXT NOT NULL DEFAULT '{}',
        last_run_at TEXT,
        last_content_hash TEXT,
        last_summary TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS layout_versions (
        layout_id TEXT NOT NULL REFERENCES layouts(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        name TEXT NOT NULL,
        canvas_json TEXT NOT NULL,
        style_json TEXT NOT NULL,
        tree_json TEXT NOT NULL,
        display_override_json TEXT NOT NULL DEFAULT '{}',
        restored_from_version INTEGER,
        created_at TEXT NOT NULL,
        PRIMARY KEY (layout_id, version)
      );

      CREATE INDEX IF NOT EXISTS idx_layout_versions_layout_desc
        ON layout_versions (layout_id, version DESC);

      CREATE TABLE IF NOT EXISTS triggers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        priority INTEGER NOT NULL DEFAULT 10,
        max_active_sec INTEGER NOT NULL DEFAULT 900,
        ha_rule_json TEXT,
        active INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'api',
        reason TEXT,
        activated_at TEXT,
        expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      DROP TABLE IF EXISTS active_interruptions;

      CREATE TABLE IF NOT EXISTS access_points (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        base_url TEXT NOT NULL,
        ui_url TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ap_tag_observations (
        ap_id TEXT NOT NULL REFERENCES access_points(id) ON DELETE CASCADE,
        mac TEXT NOT NULL,
        alias TEXT NOT NULL DEFAULT '',
        hw_type INTEGER NOT NULL,
        type_name TEXT NOT NULL DEFAULT '',
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        hw_color TEXT NOT NULL DEFAULT 'BWR',
        bpp INTEGER NOT NULL DEFAULT 2,
        buf_rot INTEGER NOT NULL DEFAULT 0,
        capabilities INTEGER NOT NULL DEFAULT 0,
        ap_rotate INTEGER NOT NULL DEFAULT 0,
        ap_lut INTEGER NOT NULL DEFAULT 0,
        ap_invert INTEGER NOT NULL DEFAULT 0,
        pull_interval_sec INTEGER NOT NULL DEFAULT 0,
        effective_pull_sec INTEGER NOT NULL DEFAULT 40,
        battery_mv INTEGER NOT NULL DEFAULT 0,
        rssi INTEGER NOT NULL DEFAULT 0,
        lqi INTEGER NOT NULL DEFAULT 0,
        temperature INTEGER NOT NULL DEFAULT 0,
        ap_hash TEXT NOT NULL DEFAULT '',
        pending INTEGER NOT NULL DEFAULT 0,
        last_seen INTEGER NOT NULL DEFAULT 0,
        ap_epoch INTEGER NOT NULL DEFAULT 0,
        estimated_last_seen_ms INTEGER NOT NULL DEFAULT 0,
        synced_at TEXT NOT NULL,
        PRIMARY KEY (ap_id, mac)
      );

      CREATE INDEX IF NOT EXISTS idx_ap_tag_observations_mac
        ON ap_tag_observations (mac);

      CREATE TABLE IF NOT EXISTS tag_trigger_state (
        mac TEXT PRIMARY KEY,
        active_trigger_ids_json TEXT NOT NULL DEFAULT '[]',
        effective_layout_id TEXT REFERENCES layouts(id) ON DELETE SET NULL,
        effective_settings_hash TEXT,
        last_pushed_ap_id TEXT,
        last_pushed_content_hash TEXT,
        last_pushed_bitmap_hash TEXT,
        last_pushed_at TEXT,
        last_push_bytes INTEGER,
        last_push_format TEXT,
        pre_trigger_blob_hash TEXT,
        pre_trigger_pull_interval_sec INTEGER,
        trigger_interval_applied INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS display_bindings (
        mac TEXT PRIMARY KEY,
        layout_id TEXT REFERENCES layouts(id) ON DELETE SET NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        schedule_json TEXT NOT NULL DEFAULT '{}',
        trigger_bindings_json TEXT NOT NULL DEFAULT '[]',
        color_mode TEXT NOT NULL DEFAULT 'inherit',
        rotate INTEGER NOT NULL DEFAULT 0,
        lut INTEGER NOT NULL DEFAULT 1,
        dither INTEGER NOT NULL DEFAULT 0,
        invert INTEGER NOT NULL DEFAULT 0,
        checkin_interval_sec INTEGER NOT NULL DEFAULT -1,
        selective_mode TEXT NOT NULL DEFAULT 'auto',
        selective_full_interval INTEGER NOT NULL DEFAULT 10,
        live_push_enabled INTEGER NOT NULL DEFAULT 0,
        live_push_cooldown_sec INTEGER NOT NULL DEFAULT 60,
        pinned_ap_id TEXT REFERENCES access_points(id) ON DELETE SET NULL,
        last_pushed_ap_id TEXT,
        settings_hash TEXT,
        last_pushed_content_hash TEXT,
        last_pushed_bitmap_hash TEXT,
        last_pushed_at TEXT,
        last_push_bytes INTEGER,
        last_push_format TEXT,
        last_push_error TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tag_cache (
        mac TEXT PRIMARY KEY,
        alias TEXT NOT NULL DEFAULT '',
        hw_type INTEGER NOT NULL,
        type_name TEXT NOT NULL DEFAULT '',
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        hw_color TEXT NOT NULL DEFAULT 'BWR',
        bpp INTEGER NOT NULL DEFAULT 2,
        buf_rot INTEGER NOT NULL DEFAULT 0,
        capabilities INTEGER NOT NULL DEFAULT 0,
        ap_rotate INTEGER NOT NULL DEFAULT 0,
        ap_lut INTEGER NOT NULL DEFAULT 0,
        ap_invert INTEGER NOT NULL DEFAULT 0,
        pull_interval_sec INTEGER NOT NULL DEFAULT 0,
        effective_pull_sec INTEGER NOT NULL DEFAULT 40,
        battery_mv INTEGER NOT NULL DEFAULT 0,
        rssi INTEGER NOT NULL DEFAULT 0,
        lqi INTEGER NOT NULL DEFAULT 0,
        temperature INTEGER NOT NULL DEFAULT 0,
        ap_hash TEXT NOT NULL DEFAULT '',
        pending INTEGER NOT NULL DEFAULT 0,
        last_seen INTEGER NOT NULL DEFAULT 0,
        synced_at TEXT NOT NULL,
        active_ap_id TEXT REFERENCES access_points(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS image_blobs (
        payload_hash TEXT PRIMARY KEY,
        datatype INTEGER NOT NULL,
        format_label TEXT NOT NULL,
        payload_bytes INTEGER NOT NULL,
        raw_bytes INTEGER NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        color_mode TEXT NOT NULL,
        rotate INTEGER NOT NULL DEFAULT 0,
        dither INTEGER NOT NULL DEFAULT 0,
        invert INTEGER NOT NULL DEFAULT 0,
        plugin_id TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        bin_path TEXT NOT NULL,
        png_path TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS display_image_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mac TEXT NOT NULL,
        layout_id TEXT,
        source_label TEXT NOT NULL,
        ap_id TEXT,
        payload_hash TEXT NOT NULL REFERENCES image_blobs(payload_hash),
        content_hash TEXT NOT NULL,
        trigger TEXT NOT NULL,
        lut INTEGER NOT NULL DEFAULT 0,
        pushed_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_display_image_history_mac_time
        ON display_image_history (mac, pushed_at DESC, id DESC);

      CREATE TABLE IF NOT EXISTS layout_displayed_content (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        layout_id TEXT NOT NULL,
        layout_version INTEGER NOT NULL,
        mac TEXT,
        ap_id TEXT,
        payload_hash TEXT NOT NULL REFERENCES image_blobs(payload_hash),
        content_hash TEXT NOT NULL,
        trigger TEXT NOT NULL,
        is_mock INTEGER NOT NULL DEFAULT 0,
        summary TEXT,
        displayed_at TEXT NOT NULL,
        FOREIGN KEY (layout_id, layout_version) REFERENCES layout_versions(layout_id, version) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_layout_displayed_content_layout_ver_time
        ON layout_displayed_content (layout_id, layout_version, displayed_at DESC, id DESC);

      CREATE INDEX IF NOT EXISTS idx_layout_displayed_content_layout_time
        ON layout_displayed_content (layout_id, displayed_at DESC, id DESC);

      CREATE TABLE IF NOT EXISTS run_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        layout_id TEXT NOT NULL,
        trigger TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL,
        content_hash TEXT,
        summary TEXT,
        displays_evaluated INTEGER NOT NULL DEFAULT 0,
        displays_pushed INTEGER NOT NULL DEFAULT 0,
        displays_skipped INTEGER NOT NULL DEFAULT 0,
        details_json TEXT NOT NULL DEFAULT '[]'
      );

      CREATE INDEX IF NOT EXISTS idx_run_history_started
        ON run_history (started_at DESC, id DESC);

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    const tagCols = this.db.prepare('PRAGMA table_info(tag_cache)').all() as Array<{ name: string }>;
    if (!tagCols.some((c) => c.name === 'active_ap_id')) {
      this.db.exec('ALTER TABLE tag_cache ADD COLUMN active_ap_id TEXT REFERENCES access_points(id) ON DELETE SET NULL;');
    }

    // Add per-tag schedule, trigger_bindings, and live push columns to display_bindings if upgrading
    const bindingCols = this.db.prepare('PRAGMA table_info(display_bindings)').all() as Array<{ name: string }>;
    if (!bindingCols.some((c) => c.name === 'schedule_json')) {
      this.db.exec("ALTER TABLE display_bindings ADD COLUMN schedule_json TEXT NOT NULL DEFAULT '{}';");
    }
    if (!bindingCols.some((c) => c.name === 'trigger_bindings_json')) {
      this.db.exec("ALTER TABLE display_bindings ADD COLUMN trigger_bindings_json TEXT NOT NULL DEFAULT '[]';");
    }
    if (!bindingCols.some((c) => c.name === 'live_push_enabled')) {
      this.db.exec('ALTER TABLE display_bindings ADD COLUMN live_push_enabled INTEGER NOT NULL DEFAULT 0;');
    }
    if (!bindingCols.some((c) => c.name === 'live_push_cooldown_sec')) {
      this.db.exec('ALTER TABLE display_bindings ADD COLUMN live_push_cooldown_sec INTEGER NOT NULL DEFAULT 60;');
    }

    // Seamless migration from legacy interruptions tables / columns
    if (this.hasTable('interruptions')) {
      this.db.exec(`
        INSERT OR IGNORE INTO triggers (
          id, name, description, priority, max_active_sec, ha_rule_json, active, source,
          reason, activated_at, expires_at, created_at, updated_at
        )
        SELECT id, name, description, priority, max_active_sec, NULL, active, source,
               reason, activated_at, expires_at, created_at, updated_at
        FROM interruptions;
      `);
    }
    if (bindingCols.some((c) => c.name === 'interruption_bindings_json')) {
      const legacyBindings = this.db
        .prepare("SELECT mac, interruption_bindings_json, trigger_bindings_json FROM display_bindings WHERE interruption_bindings_json != '[]' AND interruption_bindings_json != ''")
        .all() as Array<{ mac: string; interruption_bindings_json: string; trigger_bindings_json: string }>;
      const updMigrated = this.db.prepare('UPDATE display_bindings SET trigger_bindings_json = ? WHERE mac = ?');
      for (const lb of legacyBindings) {
        if (lb.trigger_bindings_json && lb.trigger_bindings_json !== '[]') continue;
        try {
          const parsed = JSON.parse(lb.interruption_bindings_json);
          const migrated = normalizeTagTriggerBindings(parsed, DEFAULT_TIMEZONE);
          updMigrated.run(JSON.stringify(migrated), lb.mac);
        } catch {
          // ignore malformed legacy row
        }
      }
    }
    if (this.hasTable('tag_interruption_state')) {
      this.db.exec('DROP TABLE IF EXISTS tag_interruption_state;');
    }
    if (this.hasTable('interruptions')) {
      this.db.exec('DROP TABLE IF EXISTS interruptions;');
    }

    // If upgrading layouts from schema that had schedule_json/enabled/interruption_config_json:
    // copy each layout's old schedule onto bound display_bindings (if not set) and recreate clean layouts table.
    const layoutCols = this.db.prepare('PRAGMA table_info(layouts)').all() as Array<{ name: string }>;
    if (layoutCols.some((c) => c.name === 'schedule_json')) {
      const legacyLayouts = this.db
        .prepare('SELECT id, schedule_json, enabled, style_json, tree_json FROM layouts')
        .all() as Array<{ id: string; schedule_json: string; enabled: number; style_json: string; tree_json: string }>;
      const updBinding = this.db.prepare(
        "UPDATE display_bindings SET schedule_json = ?, enabled = CASE WHEN enabled = 1 AND ? = 0 THEN 0 ELSE enabled END WHERE layout_id = ? AND (schedule_json = '{}' OR schedule_json = '')"
      );
      const updLayoutTree = this.db.prepare('UPDATE layouts SET style_json = ?, tree_json = ? WHERE id = ?');
      for (const ll of legacyLayouts) {
        updBinding.run(ll.schedule_json || '{}', ll.enabled, ll.id);
        try {
          const rawSt = JSON.parse(ll.style_json || '{}') as Record<string, unknown>;
          const legacyGap = typeof rawSt.gap === 'number' ? rawSt.gap : 4;
          const cleanStyle = normalizeLayoutStyle(rawSt as Partial<LayoutStyle>);
          const migratedTree = normalizeLayoutNode(JSON.parse(ll.tree_json), new Set(), legacyGap);
          updLayoutTree.run(JSON.stringify(cleanStyle), JSON.stringify(migratedTree), ll.id);
        } catch {
          // ignore malformed row
        }
      }

      this.db.exec('PRAGMA foreign_keys = OFF;');
      try {
        this.db.exec(`
          CREATE TABLE layouts_new (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 1,
            canvas_json TEXT NOT NULL,
            style_json TEXT NOT NULL,
            tree_json TEXT NOT NULL,
            display_override_json TEXT NOT NULL DEFAULT '{}',
            tile_cache_json TEXT NOT NULL DEFAULT '{}',
            last_run_at TEXT,
            last_content_hash TEXT,
            last_summary TEXT,
            last_error TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          INSERT INTO layouts_new (
            id, name, version, canvas_json, style_json, tree_json, display_override_json, tile_cache_json,
            last_run_at, last_content_hash, last_summary, last_error, created_at, updated_at
          )
          SELECT id, name, 1, canvas_json, style_json, tree_json, display_override_json, tile_cache_json,
                 last_run_at, last_content_hash, last_summary, last_error, created_at, updated_at
          FROM layouts;
          DROP TABLE layouts;
          ALTER TABLE layouts_new RENAME TO layouts;
        `);
      } finally {
        this.db.exec('PRAGMA foreign_keys = ON;');
      }
    }

    // Add version column to layouts if upgrading from unversioned schema, and ensure v1 snapshots exist
    const postLayoutCols = this.db.prepare('PRAGMA table_info(layouts)').all() as Array<{ name: string }>;
    if (!postLayoutCols.some((c) => c.name === 'version')) {
      this.db.exec('ALTER TABLE layouts ADD COLUMN version INTEGER NOT NULL DEFAULT 1;');
    }
    // Seed v1 snapshots for any pre-existing layouts (WITHOUT backfilling display_image_history)
    this.db.exec(`
      INSERT OR IGNORE INTO layout_versions (
        layout_id, version, name, canvas_json, style_json, tree_json, display_override_json, restored_from_version, created_at
      )
      SELECT id, version, name, canvas_json, style_json, tree_json, display_override_json, NULL, created_at
      FROM layouts;
    `);

    // Ensure triggers table has ha_rule_json if upgrading
    const trigCols = this.db.prepare('PRAGMA table_info(triggers)').all() as Array<{ name: string }>;
    if (!trigCols.some((c) => c.name === 'ha_rule_json')) {
      this.db.exec('ALTER TABLE triggers ADD COLUMN ha_rule_json TEXT;');
    }

    // Add check-in interval columns for rendering settings & AP interval tracking
    const bindingCols2 = this.db.prepare('PRAGMA table_info(display_bindings)').all() as Array<{ name: string }>;
    if (!bindingCols2.some((c) => c.name === 'checkin_interval_sec')) {
      this.db.exec('ALTER TABLE display_bindings ADD COLUMN checkin_interval_sec INTEGER NOT NULL DEFAULT -1;');
    }
    if (!bindingCols2.some((c) => c.name === 'selective_mode')) {
      this.db.exec("ALTER TABLE display_bindings ADD COLUMN selective_mode TEXT NOT NULL DEFAULT 'auto';");
    }
    if (!bindingCols2.some((c) => c.name === 'selective_full_interval')) {
      this.db.exec('ALTER TABLE display_bindings ADD COLUMN selective_full_interval INTEGER NOT NULL DEFAULT 10;');
    }
    this.db.exec("UPDATE display_bindings SET color_mode = 'inherit' WHERE color_mode = 'auto';");
    this.db.exec('UPDATE display_bindings SET lut = 1 WHERE lut IS NULL;');

    const tcCols = this.db.prepare('PRAGMA table_info(tag_cache)').all() as Array<{ name: string }>;
    if (!tcCols.some((c) => c.name === 'pull_interval_sec')) {
      this.db.exec('ALTER TABLE tag_cache ADD COLUMN pull_interval_sec INTEGER NOT NULL DEFAULT 0;');
    }
    if (!tcCols.some((c) => c.name === 'effective_pull_sec')) {
      this.db.exec('ALTER TABLE tag_cache ADD COLUMN effective_pull_sec INTEGER NOT NULL DEFAULT 40;');
    }

    const obsCols = this.db.prepare('PRAGMA table_info(ap_tag_observations)').all() as Array<{ name: string }>;
    if (!obsCols.some((c) => c.name === 'pull_interval_sec')) {
      this.db.exec('ALTER TABLE ap_tag_observations ADD COLUMN pull_interval_sec INTEGER NOT NULL DEFAULT 0;');
    }
    if (!obsCols.some((c) => c.name === 'effective_pull_sec')) {
      this.db.exec('ALTER TABLE ap_tag_observations ADD COLUMN effective_pull_sec INTEGER NOT NULL DEFAULT 40;');
    }

    const recentCols = this.db.prepare('PRAGMA table_info(plugin_recent_places)').all() as Array<{ name: string }>;
    if (recentCols.length > 0 && !recentCols.some((c) => c.name === 'badge')) {
      this.db.exec("ALTER TABLE plugin_recent_places ADD COLUMN badge TEXT NOT NULL DEFAULT '';");
    }
  }

  private seedDefaults(): void {
    const now = new Date().toISOString();
    const defaultSettings: Record<string, string> = {
      oepl_ap_url: DEFAULT_OEPL_AP_URL,
      ap_ui_url: DEFAULT_AP_UI_URL,
      timezone: DEFAULT_TIMEZONE,
      tag_sync_interval_sec: '60',
    };
    const insertSetting = this.db.prepare('INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(defaultSettings)) {
      insertSetting.run(k, v);
    }

    const apCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM access_points').get() as { cnt: number };
    if (apCount.cnt === 0) {
      let seededFromEnv = false;
      const rawApsJson = (process.env.OEPL_APS || DEFAULT_OEPL_APS_JSON || '').trim();
      if (rawApsJson) {
        try {
          const parsed = JSON.parse(rawApsJson) as unknown;
          if (Array.isArray(parsed) && parsed.length > 0) {
            const insertAp = this.db.prepare(
              `INSERT INTO access_points (id, name, base_url, ui_url, enabled, sort_order, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            );
            let order = 0;
            for (const entry of parsed) {
              if (!entry || typeof entry !== 'object') continue;
              const rec = entry as Record<string, unknown>;
              if (typeof rec.baseUrl !== 'string' || !rec.baseUrl.trim()) continue;
              const baseUrl = normalizeApUrl(rec.baseUrl);
              const uiUrl = typeof rec.uiUrl === 'string' && rec.uiUrl.trim() ? normalizeApUrl(rec.uiUrl) : '';
              const id =
                typeof rec.id === 'string' && rec.id.trim()
                  ? rec.id.trim()
                  : order === 0
                    ? 'default'
                    : `ap-${crypto.randomUUID().slice(0, 8)}`;
              const name =
                typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : `OEPL AP ${order + 1}`;
              const enabled = rec.enabled === false ? 0 : 1;
              insertAp.run(id, name, baseUrl, uiUrl, enabled, order, now, now);
              order++;
            }
            seededFromEnv = order > 0;
          }
        } catch {
          // Fall back to single-AP migration if OEPL_APS JSON is malformed
        }
      }

      if (!seededFromEnv) {
        const settingRows = this.db
          .prepare("SELECT key, value FROM app_settings WHERE key IN ('oepl_ap_url', 'ap_ui_url')")
          .all() as { key: string; value: string }[];
        const map = new Map(settingRows.map((r) => [r.key, r.value]));
        const baseUrl = (map.get('oepl_ap_url') || DEFAULT_OEPL_AP_URL).trim().replace(/\/+$/, '');
        const uiUrl = (map.get('ap_ui_url') || DEFAULT_AP_UI_URL).trim().replace(/\/+$/, '');
        this.db
          .prepare(
            `INSERT INTO access_points (id, name, base_url, ui_url, enabled, sort_order, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run('default', 'Primary AP', baseUrl, uiUrl, 1, 0, now, now);
      }
    }

    const layoutCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM layouts').get() as { cnt: number };
    if (layoutCount.cnt === 0) {
      for (const preset of DEFAULT_LAYOUT_PRESETS) {
        this.createLayout({
          id: preset.id,
          name: preset.name,
          canvas: preset.canvas,
          style: preset.style,
          tree: preset.tree,
          displayOverride: preset.displayOverride,
        });
      }
    }
  }

  close(): void {
    this.db.close();
  }

  // ── App Settings ──────────────────────────────────────────────────────

  getSettings(): AppSettingsDto {
    const rows = this.db.prepare('SELECT key, value FROM app_settings').all() as { key: string; value: string }[];
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const aps = this.listAccessPoints();
    const primaryAp = aps.find((a) => a.enabled !== 0) ?? aps[0];
    return {
      oeplApUrl: primaryAp ? primaryAp.base_url : (map.get('oepl_ap_url') || DEFAULT_OEPL_AP_URL).replace(/\/+$/, ''),
      apUiUrl: primaryAp
        ? primaryAp.ui_url || primaryAp.base_url
        : (map.get('ap_ui_url') || DEFAULT_AP_UI_URL).replace(/\/+$/, ''),
      timezone: map.get('timezone') || DEFAULT_TIMEZONE,
      tagSyncIntervalSec: Math.max(10, Number(map.get('tag_sync_interval_sec') || 60)),
    };
  }

  updateSettings(patch: Partial<AppSettingsDto>): AppSettingsDto {
    const upsert = this.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    if (patch.oeplApUrl !== undefined) upsert.run('oepl_ap_url', patch.oeplApUrl.trim().replace(/\/+$/, ''));
    if (patch.apUiUrl !== undefined) upsert.run('ap_ui_url', patch.apUiUrl.trim().replace(/\/+$/, ''));
    if (patch.timezone !== undefined) upsert.run('timezone', patch.timezone.trim());
    if (patch.tagSyncIntervalSec !== undefined) {
      upsert.run('tag_sync_interval_sec', String(Math.max(10, Math.round(patch.tagSyncIntervalSec))));
    }
    if (patch.oeplApUrl !== undefined || patch.apUiUrl !== undefined) {
      const aps = this.listAccessPoints();
      const primaryAp = aps.find((a) => a.enabled !== 0) ?? aps[0];
      if (primaryAp) {
        this.updateAccessPoint(primaryAp.id, {
          baseUrl: patch.oeplApUrl !== undefined ? patch.oeplApUrl : undefined,
          uiUrl: patch.apUiUrl !== undefined ? patch.apUiUrl : undefined,
        });
      }
    }
    return this.getSettings();
  }

  // ── Plugin Global Settings ────────────────────────────────────────────

  getPluginSettings(pluginId: string): Record<string, unknown> {
    const row = this.db
      .prepare('SELECT config_json FROM plugin_settings WHERE plugin_id = ?')
      .get(pluginId) as { config_json: string } | undefined;
    if (!row?.config_json) return {};
    try {
      const parsed = JSON.parse(row.config_json) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }

  upsertPluginSettings(pluginId: string, config: Record<string, unknown>): Record<string, unknown> {
    const now = new Date().toISOString();
    const json = JSON.stringify(config);
    this.db
      .prepare(
        `INSERT INTO plugin_settings (plugin_id, config_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(plugin_id) DO UPDATE SET
           config_json = excluded.config_json,
           updated_at = excluded.updated_at`
      )
      .run(pluginId, json, now);
    return this.getPluginSettings(pluginId);
  }

  // ── Plugin Recent Places / Lookup History ─────────────────────────────

  private toPluginRecentPlaceDto(row: {
    plugin_id: string;
    field_key: string;
    value: string;
    label: string;
    subtitle: string;
    badge: string;
    meta_json: string;
    used_at: string;
  }): PluginRecentPlaceDto {
    let meta: Record<string, unknown> | undefined;
    try {
      const parsed = JSON.parse(row.meta_json || '{}') as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed as object).length > 0) {
        meta = parsed as Record<string, unknown>;
      }
    } catch {
      meta = undefined;
    }
    return {
      pluginId: row.plugin_id,
      fieldKey: row.field_key,
      value: row.value,
      label: row.label,
      ...(row.subtitle ? { subtitle: row.subtitle } : {}),
      ...(row.badge ? { badge: row.badge } : {}),
      ...(meta ? { meta } : {}),
      usedAt: row.used_at,
    };
  }

  listPluginRecentPlaces(pluginId: string, fieldKey?: string, limit = 10): PluginRecentPlaceDto[] {
    const clamped = Math.max(1, Math.min(50, Math.round(limit)));
    if (fieldKey) {
      const rows = this.db
        .prepare(
          `SELECT plugin_id, field_key, value, label, subtitle, badge, meta_json, used_at
           FROM plugin_recent_places
           WHERE plugin_id = ? AND field_key = ?
           ORDER BY used_at DESC, rowid DESC
           LIMIT ?`
        )
        .all(pluginId, fieldKey, clamped) as Array<{
        plugin_id: string;
        field_key: string;
        value: string;
        label: string;
        subtitle: string;
        badge: string;
        meta_json: string;
        used_at: string;
      }>;
      return rows.map((r) => this.toPluginRecentPlaceDto(r));
    }
    const rows = this.db
      .prepare(
        `SELECT plugin_id, field_key, value, label, subtitle, badge, meta_json, used_at
         FROM plugin_recent_places
         WHERE plugin_id = ?
         ORDER BY used_at DESC, rowid DESC`
      )
      .all(pluginId) as Array<{
      plugin_id: string;
      field_key: string;
      value: string;
      label: string;
      subtitle: string;
      badge: string;
      meta_json: string;
      used_at: string;
    }>;
    return rows.map((r) => this.toPluginRecentPlaceDto(r));
  }

  getPluginRecentPlacesMap(pluginId: string, limit = 10): Record<string, PluginRecentPlaceDto[]> {
    const clamped = Math.max(1, Math.min(50, Math.round(limit)));
    const all = this.listPluginRecentPlaces(pluginId, undefined, clamped);
    const out: Record<string, PluginRecentPlaceDto[]> = {};
    for (const item of all) {
      const list = (out[item.fieldKey] ??= []);
      if (list.length < clamped) {
        list.push(item);
      }
    }
    return out;
  }

  recordPluginRecentPlace(
    pluginId: string,
    fieldKey: string,
    item: PluginLookupItem,
    maxItems = 10
  ): PluginRecentPlaceDto[] {
    const value = String(item.value ?? '').trim();
    if (!value) {
      return this.listPluginRecentPlaces(pluginId, fieldKey, maxItems);
    }
    const clampedMax = Math.max(1, Math.min(50, Math.round(maxItems)));
    const incomingLabel = String(item.label ?? '').trim();
    const incomingSubtitle = typeof item.subtitle === 'string' ? item.subtitle.trim() : '';
    const incomingBadge = typeof item.badge === 'string' ? item.badge.trim() : '';
    const incomingMeta =
      item.meta && typeof item.meta === 'object' && !Array.isArray(item.meta) ? item.meta : {};
    const now = new Date().toISOString();

    const existing = this.db
      .prepare(
        `SELECT label, subtitle, badge, meta_json
         FROM plugin_recent_places
         WHERE plugin_id = ? AND field_key = ? AND value = ?`
      )
      .get(pluginId, fieldKey, value) as
      | { label: string; subtitle: string; badge: string; meta_json: string }
      | undefined;

    const isBare = !incomingLabel || incomingLabel === value;
    if (existing && isBare && existing.label && existing.label !== value) {
      this.db
        .prepare(
          `UPDATE plugin_recent_places
           SET used_at = ?,
               badge = CASE WHEN ? != '' THEN ? ELSE badge END
           WHERE plugin_id = ? AND field_key = ? AND value = ?`
        )
        .run(now, incomingBadge, incomingBadge, pluginId, fieldKey, value);
    } else {
      const finalLabel = incomingLabel || value;
      const finalMetaJson = JSON.stringify(incomingMeta);
      this.db
        .prepare(
          `INSERT INTO plugin_recent_places (plugin_id, field_key, value, label, subtitle, badge, meta_json, used_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(plugin_id, field_key, value) DO UPDATE SET
             label = excluded.label,
             subtitle = excluded.subtitle,
             badge = excluded.badge,
             meta_json = excluded.meta_json,
             used_at = excluded.used_at`
        )
        .run(pluginId, fieldKey, value, finalLabel, incomingSubtitle, incomingBadge, finalMetaJson, now);
    }

    // Trim oldest entries beyond maxItems
    this.db
      .prepare(
        `DELETE FROM plugin_recent_places
         WHERE plugin_id = ? AND field_key = ? AND value NOT IN (
           SELECT value FROM plugin_recent_places
           WHERE plugin_id = ? AND field_key = ?
           ORDER BY used_at DESC, rowid DESC
           LIMIT ?
         )`
      )
      .run(pluginId, fieldKey, pluginId, fieldKey, clampedMax);

    return this.listPluginRecentPlaces(pluginId, fieldKey, clampedMax);
  }

  deletePluginRecentPlace(pluginId: string, fieldKey: string, value: string): boolean {
    const res = this.db
      .prepare('DELETE FROM plugin_recent_places WHERE plugin_id = ? AND field_key = ? AND value = ?')
      .run(pluginId, fieldKey, value.trim());
    return Number(res.changes) > 0;
  }

  clearPluginRecentPlaces(pluginId: string, fieldKey: string): number {
    const res = this.db
      .prepare('DELETE FROM plugin_recent_places WHERE plugin_id = ? AND field_key = ?')
      .run(pluginId, fieldKey);
    return Number(res.changes);
  }

  // ── Plugin Custom Saved Mocks ─────────────────────────────────────────

  listPluginCustomMocks(pluginId: string): PluginCustomMockRow[] {
    return this.db
      .prepare(
        `SELECT id, plugin_id, label, data_json, content_hash, summary, source_config_json, created_at, updated_at
         FROM plugin_custom_mocks
         WHERE plugin_id = ?
         ORDER BY updated_at DESC, rowid DESC`
      )
      .all(pluginId) as unknown as PluginCustomMockRow[];
  }

  listPluginCustomMockMeta(pluginId: string): MockScenarioMeta[] {
    const rows = this.db
      .prepare(
        `SELECT id, label, updated_at
         FROM plugin_custom_mocks
         WHERE plugin_id = ?
         ORDER BY updated_at DESC, rowid DESC`
      )
      .all(pluginId) as unknown as Array<{ id: string; label: string; updated_at: string }>;
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      isCustom: true,
      updatedAt: r.updated_at,
    }));
  }

  getPluginCustomMock(pluginId: string, scenarioId: string): PluginCustomMockRow | undefined {
    return this.db
      .prepare(
        `SELECT id, plugin_id, label, data_json, content_hash, summary, source_config_json, created_at, updated_at
         FROM plugin_custom_mocks
         WHERE plugin_id = ? AND id = ?`
      )
      .get(pluginId, scenarioId) as unknown as PluginCustomMockRow | undefined;
  }

  upsertPluginCustomMock(params: {
    id?: string;
    pluginId: string;
    label: string;
    dataJson: string;
    contentHash: string;
    summary?: string;
    sourceConfig?: Record<string, unknown>;
  }): PluginCustomMockRow {
    const now = new Date().toISOString();
    const id = params.id && params.id.trim() ? params.id.trim() : `custom:${crypto.randomBytes(6).toString('hex')}`;
    const existing = this.getPluginCustomMock(params.pluginId, id);
    const createdAt = existing?.created_at ?? now;
    const summary = params.summary ?? '';
    const sourceConfigJson = JSON.stringify(params.sourceConfig ?? {});
    this.db
      .prepare(
        `INSERT INTO plugin_custom_mocks
           (id, plugin_id, label, data_json, content_hash, summary, source_config_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(plugin_id, id) DO UPDATE SET
           label = excluded.label,
           data_json = excluded.data_json,
           content_hash = excluded.content_hash,
           summary = excluded.summary,
           source_config_json = excluded.source_config_json,
           updated_at = excluded.updated_at`
      )
      .run(
        id,
        params.pluginId,
        params.label.trim(),
        params.dataJson,
        params.contentHash,
        summary,
        sourceConfigJson,
        createdAt,
        now
      );
    return this.getPluginCustomMock(params.pluginId, id)!;
  }

  deletePluginCustomMock(pluginId: string, scenarioId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM plugin_custom_mocks WHERE plugin_id = ? AND id = ?')
      .run(pluginId, scenarioId);
    return Number(res.changes) > 0;
  }

  // ── Access Points ─────────────────────────────────────────────────────

  listAccessPoints(): AccessPointRow[] {
    return this.db
      .prepare('SELECT * FROM access_points ORDER BY sort_order ASC, created_at ASC, id ASC')
      .all() as unknown as AccessPointRow[];
  }

  getAccessPoint(id: string): AccessPointRow | undefined {
    return this.db.prepare('SELECT * FROM access_points WHERE id = ?').get(id) as unknown as AccessPointRow | undefined;
  }

  findAccessPointByBaseUrl(baseUrl: string, excludeId?: string): AccessPointRow | undefined {
    const norm = baseUrl.trim().replace(/\/+$/, '').toLowerCase();
    for (const ap of this.listAccessPoints()) {
      if (excludeId && ap.id === excludeId) continue;
      if (ap.base_url.trim().replace(/\/+$/, '').toLowerCase() === norm) {
        return ap;
      }
    }
    return undefined;
  }

  toAccessPointDto(row: AccessPointRow): AccessPointDto {
    return {
      id: row.id,
      name: row.name,
      baseUrl: row.base_url,
      uiUrl: row.ui_url,
      enabled: row.enabled !== 0,
      sortOrder: row.sort_order,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  createAccessPoint(input: {
    id?: string;
    name: string;
    baseUrl: string;
    uiUrl?: string;
    enabled?: boolean;
    sortOrder?: number;
  }): AccessPointRow {
    const name = input.name.trim();
    if (!name) throw new Error('Access Point name is required');
    const baseUrl = normalizeApUrl(input.baseUrl);
    const uiUrl = input.uiUrl && input.uiUrl.trim() ? normalizeApUrl(input.uiUrl) : '';
    if (this.findAccessPointByBaseUrl(baseUrl)) {
      throw new Error(`An Access Point with URL ${baseUrl} already exists`);
    }
    const existing = this.listAccessPoints();
    const maxSort = existing.reduce((m, a) => Math.max(m, a.sort_order), -1);
    const sortOrder = Number.isFinite(Number(input.sortOrder)) ? Math.round(Number(input.sortOrder)) : maxSort + 1;
    const enabled = input.enabled === false ? 0 : 1;
    const id = input.id?.trim() || `ap-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO access_points (id, name, base_url, ui_url, enabled, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, name, baseUrl, uiUrl, enabled, sortOrder, now, now);
    return this.getAccessPoint(id)!;
  }

  updateAccessPoint(
    id: string,
    patch: {
      name?: string;
      baseUrl?: string;
      uiUrl?: string;
      enabled?: boolean;
      sortOrder?: number;
    }
  ): AccessPointRow | undefined {
    const existing = this.getAccessPoint(id);
    if (!existing) return undefined;
    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (!nextName) throw new Error('Access Point name is required');
    const nextBaseUrl = patch.baseUrl !== undefined ? normalizeApUrl(patch.baseUrl) : existing.base_url;
    if (this.findAccessPointByBaseUrl(nextBaseUrl, id)) {
      throw new Error(`An Access Point with URL ${nextBaseUrl} already exists`);
    }
    const nextUiUrl =
      patch.uiUrl !== undefined ? (patch.uiUrl.trim() ? normalizeApUrl(patch.uiUrl) : '') : existing.ui_url;
    const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled;
    const nextSortOrder =
      patch.sortOrder !== undefined && Number.isFinite(Number(patch.sortOrder))
        ? Math.round(Number(patch.sortOrder))
        : existing.sort_order;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE access_points
         SET name = ?, base_url = ?, ui_url = ?, enabled = ?, sort_order = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(nextName, nextBaseUrl, nextUiUrl, nextEnabled, nextSortOrder, now, id);
    return this.getAccessPoint(id);
  }

  deleteAccessPoint(id: string): boolean {
    const res = this.db.prepare('DELETE FROM access_points WHERE id = ?').run(id);
    const deleted = Number(res.changes) > 0;
    if (deleted) {
      this.recomputeEffectiveTags({ pruneOrphanedUnbound: true });
    }
    return deleted;
  }

  // ── Layouts ───────────────────────────────────────────────────────────

  listLayoutRows(): LayoutRow[] {
    return this.db.prepare('SELECT * FROM layouts ORDER BY created_at ASC').all() as unknown as LayoutRow[];
  }

  getLayoutRow(id: string): LayoutRow | undefined {
    return this.db.prepare('SELECT * FROM layouts WHERE id = ?').get(id) as unknown as LayoutRow | undefined;
  }

  countBoundDisplays(layoutId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM display_bindings WHERE layout_id = ?')
      .get(layoutId) as { cnt: number };
    return row.cnt;
  }

  countTriggerReferences(layoutId: string): number {
    let cnt = 0;
    for (const b of this.listBindingRows()) {
      const refs = this.parseTriggerBindings(b.trigger_bindings_json);
      if (refs.some((r) => r.layoutId === layoutId)) cnt++;
    }
    return cnt;
  }

  parseLayoutTileCache(row: LayoutRow): Record<string, TileCacheEntry> {
    if (!row.tile_cache_json) return {};
    try {
      const parsed = JSON.parse(row.tile_cache_json) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, TileCacheEntry>)
        : {};
    } catch {
      return {};
    }
  }

  toLayoutDto(row: LayoutRow): LayoutDto {
    const canvas = normalizeLayoutCanvas(JSON.parse(row.canvas_json) as Partial<LayoutCanvasSpec>);
    const rawStyle = JSON.parse(row.style_json || '{}') as Record<string, unknown>;
    const legacyGap = typeof rawStyle.gap === 'number' ? rawStyle.gap : 4;
    const style = normalizeLayoutStyle(rawStyle as Partial<LayoutStyle>);
    const tree = normalizeLayoutNode(JSON.parse(row.tree_json), new Set(), legacyGap);
    const tiles = collectTileNodes(tree);
    const tileSummary = tiles
      .filter((t) => t.pluginId && t.tileType)
      .map((t) => `${t.pluginId}/${t.tileType}`);
    const rawDisplayOverride = row.display_override_json
      ? (JSON.parse(row.display_override_json) as Partial<LayoutDisplayOverride>)
      : {};
    const version = row.version ?? 1;
    const latest = this.getLatestLayoutDisplayedContent(row.id, version);
    const latestPreview: LayoutLatestPreviewDto | null = latest
      ? {
          historyId: latest.id,
          layoutVersion: latest.layoutVersion,
          payloadHash: latest.payloadHash,
          pngUrl: latest.blob.pngUrl,
          isMock: latest.isMock,
          trigger: latest.trigger,
          mac: latest.mac,
          tagAlias: latest.tagAlias,
          displayedAt: latest.displayedAt,
        }
      : null;

    return {
      id: row.id,
      name: row.name,
      version,
      versionCount: this.countLayoutVersions(row.id),
      canvas,
      style,
      tree,
      displayOverride: normalizeDisplayOverride(rawDisplayOverride),
      boundCount: this.countBoundDisplays(row.id),
      triggerRefCount: this.countTriggerReferences(row.id),
      tileCount: tiles.length,
      tileSummary,
      latestPreview,
      displayedContentCount: this.countLayoutDisplayedContent(row.id),
      currentVersionDisplayedCount: this.countLayoutDisplayedContent(row.id, version),
      lastRunAt: row.last_run_at,
      lastContentHash: row.last_content_hash,
      lastSummary: row.last_summary,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  createLayout(input: {
    id?: string;
    name: string;
    canvas?: Partial<LayoutCanvasSpec>;
    style?: Partial<LayoutStyle>;
    tree: LayoutNode;
    displayOverride?: Partial<LayoutDisplayOverride>;
  }): LayoutRow {
    const now = new Date().toISOString();
    const id = input.id?.trim() || `layout-${crypto.randomUUID().slice(0, 8)}`;
    const name = input.name.trim();
    const canvasJson = JSON.stringify(normalizeLayoutCanvas(input.canvas));
    const styleJson = JSON.stringify(normalizeLayoutStyle(input.style));
    const treeJson = JSON.stringify(normalizeLayoutNode(input.tree));
    const displayOverrideJson = JSON.stringify(normalizeDisplayOverride(input.displayOverride));

    this.db.exec('BEGIN;');
    try {
      this.db
        .prepare(
          `INSERT INTO layouts (
            id, name, version, canvas_json, style_json, tree_json,
            display_override_json, tile_cache_json, created_at, updated_at
          ) VALUES (?, ?, 1, ?, ?, ?, ?, '{}', ?, ?)`
        )
        .run(id, name, canvasJson, styleJson, treeJson, displayOverrideJson, now, now);

      this.db
        .prepare(
          `INSERT INTO layout_versions (
            layout_id, version, name, canvas_json, style_json, tree_json,
            display_override_json, restored_from_version, created_at
          ) VALUES (?, 1, ?, ?, ?, ?, ?, NULL, ?)`
        )
        .run(id, name, canvasJson, styleJson, treeJson, displayOverrideJson, now);
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
    return this.getLayoutRow(id)!;
  }

  updateLayout(
    id: string,
    patch: {
      name?: string;
      canvas?: Partial<LayoutCanvasSpec>;
      style?: Partial<LayoutStyle>;
      tree?: LayoutNode;
      displayOverride?: Partial<LayoutDisplayOverride>;
    }
  ): LayoutRow | undefined {
    const existing = this.getLayoutRow(id);
    if (!existing) return undefined;
    const now = new Date().toISOString();

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    const nextCanvasJson =
      patch.canvas !== undefined ? JSON.stringify(normalizeLayoutCanvas(patch.canvas)) : existing.canvas_json;
    const nextStyleJson =
      patch.style !== undefined ? JSON.stringify(normalizeLayoutStyle(patch.style)) : existing.style_json;
    const nextTreeJson =
      patch.tree !== undefined ? JSON.stringify(normalizeLayoutNode(patch.tree)) : existing.tree_json;
    const existingDisplayOverrideJson = existing.display_override_json || '{}';
    const nextDisplayOverrideJson =
      patch.displayOverride !== undefined
        ? JSON.stringify(normalizeDisplayOverride(patch.displayOverride))
        : existingDisplayOverrideJson;

    const anyChanged =
      nextName !== existing.name ||
      nextCanvasJson !== existing.canvas_json ||
      nextStyleJson !== existing.style_json ||
      nextTreeJson !== existing.tree_json ||
      nextDisplayOverrideJson !== existingDisplayOverrideJson;

    if (!anyChanged) {
      return existing;
    }

    const renderAffectingChanged =
      nextTreeJson !== existing.tree_json ||
      nextStyleJson !== existing.style_json ||
      nextCanvasJson !== existing.canvas_json ||
      nextDisplayOverrideJson !== existingDisplayOverrideJson;
    const nextVersion = (existing.version ?? 1) + 1;

    this.db.exec('BEGIN;');
    try {
      this.db
        .prepare(
          `UPDATE layouts
           SET name = ?, version = ?, canvas_json = ?, style_json = ?, tree_json = ?,
               display_override_json = ?,
               last_content_hash = CASE WHEN ? THEN NULL ELSE last_content_hash END,
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          nextName,
          nextVersion,
          nextCanvasJson,
          nextStyleJson,
          nextTreeJson,
          nextDisplayOverrideJson,
          renderAffectingChanged ? 1 : 0,
          now,
          id
        );

      this.db
        .prepare(
          `INSERT INTO layout_versions (
            layout_id, version, name, canvas_json, style_json, tree_json,
            display_override_json, restored_from_version, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
        )
        .run(
          id,
          nextVersion,
          nextName,
          nextCanvasJson,
          nextStyleJson,
          nextTreeJson,
          nextDisplayOverrideJson,
          now
        );
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
    return this.getLayoutRow(id);
  }

  restoreLayoutVersion(id: string, targetVersion: number): LayoutRow | undefined {
    const existing = this.getLayoutRow(id);
    if (!existing) return undefined;
    const snapshot = this.getLayoutVersionRow(id, targetVersion);
    if (!snapshot) return undefined;

    const now = new Date().toISOString();
    const nextVersion = (existing.version ?? 1) + 1;

    this.db.exec('BEGIN;');
    try {
      this.db
        .prepare(
          `UPDATE layouts
           SET name = ?, version = ?, canvas_json = ?, style_json = ?, tree_json = ?,
               display_override_json = ?,
               last_content_hash = NULL,
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          snapshot.name,
          nextVersion,
          snapshot.canvas_json,
          snapshot.style_json,
          snapshot.tree_json,
          snapshot.display_override_json,
          now,
          id
        );

      this.db
        .prepare(
          `INSERT INTO layout_versions (
            layout_id, version, name, canvas_json, style_json, tree_json,
            display_override_json, restored_from_version, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          nextVersion,
          snapshot.name,
          snapshot.canvas_json,
          snapshot.style_json,
          snapshot.tree_json,
          snapshot.display_override_json,
          targetVersion,
          now
        );
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
    return this.getLayoutRow(id);
  }

  getLayoutVersionRow(layoutId: string, version: number): LayoutVersionRow | undefined {
    return this.db
      .prepare('SELECT * FROM layout_versions WHERE layout_id = ? AND version = ?')
      .get(layoutId, version) as unknown as LayoutVersionRow | undefined;
  }

  countLayoutVersions(layoutId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM layout_versions WHERE layout_id = ?')
      .get(layoutId) as { cnt: number };
    return row.cnt;
  }

  listAllLayoutVersionTrees(): string[] {
    const rows = this.db.prepare('SELECT tree_json FROM layout_versions').all() as Array<{ tree_json: string }>;
    return rows.map((r) => r.tree_json);
  }

  listLayoutVersions(layoutId: string): LayoutVersionDto[] {
    const rows = this.db
      .prepare('SELECT * FROM layout_versions WHERE layout_id = ? ORDER BY version DESC')
      .all(layoutId) as unknown as LayoutVersionRow[];

    return rows.map((r) => {
      const canvas = normalizeLayoutCanvas(JSON.parse(r.canvas_json) as Partial<LayoutCanvasSpec>);
      const rawStyle = JSON.parse(r.style_json || '{}') as Record<string, unknown>;
      const legacyGap = typeof rawStyle.gap === 'number' ? rawStyle.gap : 4;
      const style = normalizeLayoutStyle(rawStyle as Partial<LayoutStyle>);
      const tree = normalizeLayoutNode(JSON.parse(r.tree_json), new Set(), legacyGap);
      const rawDisplayOverride = r.display_override_json
        ? (JSON.parse(r.display_override_json) as Partial<LayoutDisplayOverride>)
        : {};
      const latest = this.getLatestLayoutDisplayedContent(layoutId, r.version);
      return {
        layoutId: r.layout_id,
        version: r.version,
        name: r.name,
        canvas,
        style,
        tree,
        displayOverride: normalizeDisplayOverride(rawDisplayOverride),
        restoredFromVersion: r.restored_from_version ?? null,
        displayedCount: this.countLayoutDisplayedContent(layoutId, r.version),
        latestPreviewUrl: latest ? latest.blob.pngUrl : null,
        createdAt: r.created_at,
      };
    });
  }

  insertLayoutDisplayedContent(entry: {
    layoutId: string;
    layoutVersion: number;
    mac?: string | null;
    apId?: string | null;
    payloadHash: string;
    contentHash: string;
    trigger: string;
    isMock: boolean;
    summary?: string | null;
    displayedAt: string;
  }): number {
    const res = this.db
      .prepare(
        `INSERT INTO layout_displayed_content (
          layout_id, layout_version, mac, ap_id, payload_hash, content_hash,
          trigger, is_mock, summary, displayed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.layoutId,
        entry.layoutVersion,
        entry.mac ? normalizeMac(entry.mac) : null,
        entry.apId ?? null,
        entry.payloadHash.toLowerCase(),
        entry.contentHash,
        entry.trigger,
        entry.isMock ? 1 : 0,
        entry.summary ?? null,
        entry.displayedAt
      );
    return Number(res.lastInsertRowid);
  }

  countLayoutDisplayedContent(layoutId: string, version?: number): number {
    const row = (
      version !== undefined
        ? this.db
            .prepare('SELECT COUNT(*) AS cnt FROM layout_displayed_content WHERE layout_id = ? AND layout_version = ?')
            .get(layoutId, version)
        : this.db
            .prepare('SELECT COUNT(*) AS cnt FROM layout_displayed_content WHERE layout_id = ?')
            .get(layoutId)
    ) as { cnt: number };
    return row.cnt;
  }

  getLatestLayoutDisplayedContent(layoutId: string, layoutVersion: number): LayoutDisplayedContentDto | null {
    const items = this.listLayoutDisplayedContent(layoutId, { version: layoutVersion, limit: 1 });
    return items[0] ?? null;
  }

  listLayoutDisplayedContent(
    layoutId: string,
    opts?: { version?: number; limit?: number }
  ): LayoutDisplayedContentDto[] {
    const limit = Math.max(1, Math.min(200, opts?.limit ?? 60));
    const whereClause =
      opts?.version !== undefined ? 'WHERE h.layout_id = ? AND h.layout_version = ?' : 'WHERE h.layout_id = ?';
    const sql = `
      SELECT h.*, t.alias AS tag_alias, ap.name AS ap_name,
             b.datatype, b.format_label, b.payload_bytes, b.raw_bytes,
             b.width, b.height, b.color_mode, b.rotate, b.dither, b.invert,
             b.plugin_id AS blob_source_label, b.content_hash AS blob_content_hash, b.created_at AS blob_created_at
      FROM layout_displayed_content h
      JOIN image_blobs b ON b.payload_hash = h.payload_hash
      LEFT JOIN tag_cache t ON t.mac = h.mac
      LEFT JOIN access_points ap ON ap.id = h.ap_id
      ${whereClause}
      ORDER BY h.displayed_at DESC, h.id DESC
      LIMIT ?
    `;
    const rows = (
      opts?.version !== undefined
        ? this.db.prepare(sql).all(layoutId, opts.version, limit)
        : this.db.prepare(sql).all(layoutId, limit)
    ) as unknown as Array<
      {
        id: number;
        layout_id: string;
        layout_version: number;
        mac: string | null;
        tag_alias: string | null;
        ap_id: string | null;
        ap_name: string | null;
        payload_hash: string;
        content_hash: string;
        trigger: string;
        is_mock: number;
        summary: string | null;
        displayed_at: string;
      } & ImageBlobRow & { blob_source_label: string; blob_content_hash: string; blob_created_at: string }
    >;

    return rows.map((r) => ({
      id: r.id,
      layoutId: r.layout_id,
      layoutVersion: r.layout_version,
      mac: r.mac ?? null,
      tagAlias: r.tag_alias ?? null,
      apId: r.ap_id ?? null,
      apName: r.ap_name ?? r.ap_id ?? null,
      payloadHash: r.payload_hash,
      contentHash: r.content_hash,
      trigger: r.trigger,
      isMock: r.is_mock !== 0,
      summary: r.summary ?? null,
      displayedAt: r.displayed_at,
      blob: {
        payloadHash: r.payload_hash,
        datatype: r.datatype,
        formatLabel: r.format_label,
        payloadBytes: r.payload_bytes,
        rawBytes: r.raw_bytes,
        width: r.width,
        height: r.height,
        colorMode: r.color_mode,
        rotate: r.rotate,
        dither: r.dither,
        invert: r.invert !== 0,
        sourceLabel: r.blob_source_label,
        contentHash: r.blob_content_hash,
        createdAt: r.blob_created_at,
        pngUrl: `/api/images/${r.payload_hash}.png`,
        binUrl: `/api/images/${r.payload_hash}.bin`,
      },
    }));
  }

  deleteLayout(id: string): boolean {
    this.removeBindingReferences({ layoutId: id });
    const res = this.db.prepare('DELETE FROM layouts WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  updateLayoutRunState(
    id: string,
    state: {
      lastRunAt: string;
      lastContentHash?: string | null;
      tileCache?: Record<string, TileCacheEntry>;
      lastSummary?: string | null;
      lastError?: string | null;
    }
  ): void {
    this.db
      .prepare(
        `UPDATE layouts
         SET last_run_at = ?,
             last_content_hash = COALESCE(?, last_content_hash),
             tile_cache_json = COALESCE(?, tile_cache_json),
             last_summary = ?,
             last_error = ?,
             updated_at = ?
         WHERE id = ?`
      )
      .run(
        state.lastRunAt,
        state.lastContentHash ?? null,
        state.tileCache ? JSON.stringify(state.tileCache) : null,
        state.lastSummary ?? null,
        state.lastError ?? null,
        state.lastRunAt,
        id
      );
  }

  // ── Triggers & Per-Tag Trigger State ──────────────────────────────────

  listTriggerRows(): TriggerRow[] {
    return this.db
      .prepare('SELECT * FROM triggers ORDER BY priority DESC, created_at ASC, id ASC')
      .all() as unknown as TriggerRow[];
  }

  getTriggerRow(id: string): TriggerRow | undefined {
    return this.db
      .prepare('SELECT * FROM triggers WHERE id = ?')
      .get(id) as unknown as TriggerRow | undefined;
  }

  parseTriggerHaRule(rawJson: string | null | undefined): TriggerHaRule | null {
    if (!rawJson) return null;
    try {
      return normalizeTriggerHaRule(JSON.parse(rawJson));
    } catch {
      return null;
    }
  }

  listSubscribedMacsForTrigger(triggerId: string): string[] {
    const macs: string[] = [];
    for (const b of this.listBindingRows()) {
      const refs = this.parseTriggerBindings(b.trigger_bindings_json);
      if (refs.some((r) => r.triggerId === triggerId)) {
        macs.push(normalizeMac(b.mac));
      }
    }
    return macs;
  }

  toTriggerDto(row: TriggerRow, opts?: { haRuleMatched?: boolean | null }): TriggerDto {
    const subscribedTagMacs = this.listSubscribedMacsForTrigger(row.id);
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      priority: row.priority,
      maxActiveSec: row.max_active_sec,
      haRule: this.parseTriggerHaRule(row.ha_rule_json),
      haRuleMatched: opts?.haRuleMatched ?? null,
      active: row.active !== 0,
      source: row.source,
      reason: row.reason,
      activatedAt: row.activated_at,
      expiresAt: row.expires_at,
      subscribedTagCount: subscribedTagMacs.length,
      subscribedTagMacs,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  createTrigger(input: {
    id?: string;
    name: string;
    description?: string;
    priority?: number;
    maxActiveSec?: number;
    haRule?: TriggerHaRule | null;
  }): TriggerRow {
    const name = input.name.trim();
    if (!name) throw new Error('Trigger name is required');
    const id =
      input.id?.trim() ||
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) ||
      `trig-${crypto.randomUUID().slice(0, 8)}`;
    const uniqueId = this.getTriggerRow(id) ? `${id}-${crypto.randomUUID().slice(0, 4)}` : id;
    const description = (input.description ?? '').trim();
    const priority = Number.isFinite(Number(input.priority)) ? Math.round(Number(input.priority)) : 10;
    const maxActiveSec = Number.isFinite(Number(input.maxActiveSec))
      ? Math.max(0, Math.round(Number(input.maxActiveSec)))
      : 900;
    const haRule = normalizeTriggerHaRule(input.haRule);
    const haRuleJson = haRule ? JSON.stringify(haRule) : null;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO triggers (
          id, name, description, priority, max_active_sec, ha_rule_json, active, source, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 'api', ?, ?)`
      )
      .run(uniqueId, name, description, priority, maxActiveSec, haRuleJson, now, now);
    return this.getTriggerRow(uniqueId)!;
  }

  updateTrigger(
    id: string,
    patch: {
      name?: string;
      description?: string;
      priority?: number;
      maxActiveSec?: number;
      haRule?: TriggerHaRule | null;
    }
  ): TriggerRow | undefined {
    const existing = this.getTriggerRow(id);
    if (!existing) return undefined;
    const name = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (!name) throw new Error('Trigger name cannot be empty');
    const description = patch.description !== undefined ? patch.description.trim() : existing.description;
    const priority =
      patch.priority !== undefined && Number.isFinite(Number(patch.priority))
        ? Math.round(Number(patch.priority))
        : existing.priority;
    const maxActiveSec =
      patch.maxActiveSec !== undefined && Number.isFinite(Number(patch.maxActiveSec))
        ? Math.max(0, Math.round(Number(patch.maxActiveSec)))
        : existing.max_active_sec;
    const haRuleJson =
      patch.haRule === undefined
        ? existing.ha_rule_json
        : patch.haRule === null
          ? null
          : JSON.stringify(normalizeTriggerHaRule(patch.haRule));
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE triggers
         SET name = ?, description = ?, priority = ?, max_active_sec = ?, ha_rule_json = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(name, description, priority, maxActiveSec, haRuleJson, now, id);
    return this.getTriggerRow(id);
  }

  setTriggerActiveState(
    id: string,
    state: {
      active: boolean;
      source?: TriggerSource;
      reason?: string | null;
      activatedAt?: string | null;
      expiresAt?: string | null;
    }
  ): TriggerRow | undefined {
    const existing = this.getTriggerRow(id);
    if (!existing) return undefined;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE triggers
         SET active = ?,
             source = COALESCE(?, source),
             reason = ?,
             activated_at = ?,
             expires_at = ?,
             updated_at = ?
         WHERE id = ?`
      )
      .run(
        state.active ? 1 : 0,
        state.source ?? null,
        state.active ? (state.reason !== undefined ? state.reason : existing.reason) : null,
        state.active ? (state.activatedAt ?? existing.activated_at ?? now) : null,
        state.active ? (state.expiresAt !== undefined ? state.expiresAt : existing.expires_at) : null,
        now,
        id
      );
    return this.getTriggerRow(id);
  }

  deleteTrigger(id: string): boolean {
    this.removeBindingReferences({ triggerId: id });
    const res = this.db.prepare('DELETE FROM triggers WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  getTagTriggerState(rawMac: string): TagTriggerStateRow | undefined {
    return this.db
      .prepare('SELECT * FROM tag_trigger_state WHERE mac = ?')
      .get(normalizeMac(rawMac)) as unknown as TagTriggerStateRow | undefined;
  }

  listTagTriggerStatesForTrigger(triggerId: string): TagTriggerStateRow[] {
    const all = this.db.prepare('SELECT * FROM tag_trigger_state').all() as unknown as TagTriggerStateRow[];
    return all.filter((row) => {
      try {
        const ids = JSON.parse(row.active_trigger_ids_json || '[]') as unknown;
        return Array.isArray(ids) && ids.includes(triggerId);
      } catch {
        return false;
      }
    });
  }

  upsertTagTriggerState(input: {
    mac: string;
    activeTriggerIds: string[];
    effectiveLayoutId: string | null;
    effectiveSettingsHash: string | null;
    lastPushedApId?: string | null;
    lastPushedContentHash: string | null;
    lastPushedBitmapHash: string | null;
    lastPushedAt: string | null;
    lastPushBytes: number | null;
    lastPushFormat: string | null;
    preTriggerBlobHash: string | null;
    preTriggerPullIntervalSec?: number | null;
    triggerIntervalApplied?: boolean;
  }): void {
    const mac = normalizeMac(input.mac);
    this.db
      .prepare(
        `INSERT INTO tag_trigger_state (
          mac, active_trigger_ids_json, effective_layout_id, effective_settings_hash,
          last_pushed_ap_id, last_pushed_content_hash, last_pushed_bitmap_hash,
          last_pushed_at, last_push_bytes, last_push_format, pre_trigger_blob_hash,
          pre_trigger_pull_interval_sec, trigger_interval_applied
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(mac) DO UPDATE SET
          active_trigger_ids_json = excluded.active_trigger_ids_json,
          effective_layout_id = excluded.effective_layout_id,
          effective_settings_hash = excluded.effective_settings_hash,
          last_pushed_ap_id = excluded.last_pushed_ap_id,
          last_pushed_content_hash = excluded.last_pushed_content_hash,
          last_pushed_bitmap_hash = excluded.last_pushed_bitmap_hash,
          last_pushed_at = excluded.last_pushed_at,
          last_push_bytes = excluded.last_push_bytes,
          last_push_format = excluded.last_push_format,
          pre_trigger_blob_hash = COALESCE(tag_trigger_state.pre_trigger_blob_hash, excluded.pre_trigger_blob_hash),
          pre_trigger_pull_interval_sec = COALESCE(tag_trigger_state.pre_trigger_pull_interval_sec, excluded.pre_trigger_pull_interval_sec),
          trigger_interval_applied = MAX(tag_trigger_state.trigger_interval_applied, excluded.trigger_interval_applied)`
      )
      .run(
        mac,
        JSON.stringify(input.activeTriggerIds),
        input.effectiveLayoutId,
        input.effectiveSettingsHash,
        input.lastPushedApId ?? null,
        input.lastPushedContentHash,
        input.lastPushedBitmapHash,
        input.lastPushedAt,
        input.lastPushBytes,
        input.lastPushFormat,
        input.preTriggerBlobHash,
        input.preTriggerPullIntervalSec ?? null,
        input.triggerIntervalApplied ? 1 : 0
      );
  }

  deleteTagTriggerState(rawMac: string): void {
    this.db.prepare('DELETE FROM tag_trigger_state WHERE mac = ?').run(normalizeMac(rawMac));
  }

  // ── AP Tag Observations & Routing ─────────────────────────────────────

  replaceApTagObservations(
    apId: string,
    tags: ApSyncedTag[],
    opts: { apEpoch: number; syncedAtMs?: number; pruneMissing?: boolean }
  ): string[] {
    const syncedAtMs = opts.syncedAtMs ?? Date.now();
    const syncedAt = new Date(syncedAtMs).toISOString();
    const apEpoch = Number.isFinite(opts.apEpoch) ? Math.max(0, Math.floor(opts.apEpoch)) : 0;

    const existingRows = this.db
      .prepare('SELECT mac FROM ap_tag_observations WHERE ap_id = ?')
      .all(apId) as Array<{ mac: string }>;
    const existingMacs = new Set(existingRows.map((r) => normalizeMac(r.mac)));
    const nextMacs = new Set<string>();
    const affected = new Set<string>();

    const upsertStmt = this.db.prepare(`
      INSERT INTO ap_tag_observations (
        ap_id, mac, alias, hw_type, type_name, width, height, hw_color, bpp, buf_rot,
        capabilities, ap_rotate, ap_lut, ap_invert, pull_interval_sec, effective_pull_sec, battery_mv, rssi, lqi,
        temperature, ap_hash, pending, last_seen, ap_epoch, estimated_last_seen_ms, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(ap_id, mac) DO UPDATE SET
        alias = excluded.alias,
        hw_type = excluded.hw_type,
        type_name = excluded.type_name,
        width = excluded.width,
        height = excluded.height,
        hw_color = excluded.hw_color,
        bpp = excluded.bpp,
        buf_rot = excluded.buf_rot,
        capabilities = excluded.capabilities,
        ap_rotate = excluded.ap_rotate,
        ap_lut = excluded.ap_lut,
        ap_invert = excluded.ap_invert,
        pull_interval_sec = excluded.pull_interval_sec,
        effective_pull_sec = excluded.effective_pull_sec,
        battery_mv = excluded.battery_mv,
        rssi = excluded.rssi,
        lqi = excluded.lqi,
        temperature = excluded.temperature,
        ap_hash = excluded.ap_hash,
        pending = excluded.pending,
        last_seen = excluded.last_seen,
        ap_epoch = excluded.ap_epoch,
        estimated_last_seen_ms = excluded.estimated_last_seen_ms,
        synced_at = excluded.synced_at
    `);

    for (const t of tags) {
      const mac = normalizeMac(t.mac);
      nextMacs.add(mac);
      affected.add(mac);
      const estLastSeenMs = computeEstimatedLastSeenMs(t.lastSeen, apEpoch, syncedAtMs);
      upsertStmt.run(
        apId,
        mac,
        t.alias,
        t.hwType,
        t.typeName,
        t.width,
        t.height,
        t.hwColor,
        t.bpp,
        t.bufRot,
        t.capabilities,
        t.apRotate,
        t.apLut,
        t.apInvert ? 1 : 0,
        Number(t.pullIntervalSec ?? 0),
        Number(t.effectivePullSec ?? 40),
        t.batteryMv,
        t.rssi,
        t.lqi,
        t.temperature,
        t.apHash.toLowerCase(),
        t.pending,
        t.lastSeen,
        apEpoch,
        estLastSeenMs,
        syncedAt
      );
    }

    if (opts.pruneMissing) {
      const delStmt = this.db.prepare('DELETE FROM ap_tag_observations WHERE ap_id = ? AND mac = ?');
      for (const oldMac of existingMacs) {
        if (!nextMacs.has(oldMac)) {
          delStmt.run(apId, oldMac);
          affected.add(oldMac);
        }
      }
    }

    return Array.from(affected);
  }

  listObservationsForMac(rawMac: string): ApTagObservationRow[] {
    return this.db
      .prepare('SELECT * FROM ap_tag_observations WHERE mac = ?')
      .all(normalizeMac(rawMac)) as unknown as ApTagObservationRow[];
  }

  listAllObservations(): ApTagObservationRow[] {
    return this.db.prepare('SELECT * FROM ap_tag_observations').all() as unknown as ApTagObservationRow[];
  }

  countActiveTagsByAp(): Map<string, number> {
    const rows = this.db
      .prepare('SELECT active_ap_id AS ap_id, COUNT(*) AS cnt FROM tag_cache WHERE active_ap_id IS NOT NULL GROUP BY active_ap_id')
      .all() as Array<{ ap_id: string; cnt: number }>;
    return new Map(rows.map((r) => [r.ap_id, r.cnt]));
  }

  countObservedTagsByAp(): Map<string, number> {
    const rows = this.db
      .prepare('SELECT ap_id, COUNT(*) AS cnt FROM ap_tag_observations GROUP BY ap_id')
      .all() as Array<{ ap_id: string; cnt: number }>;
    return new Map(rows.map((r) => [r.ap_id, r.cnt]));
  }

  countPinnedTagsByAp(apId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM display_bindings WHERE pinned_ap_id = ?')
      .get(apId) as { cnt: number };
    return row.cnt;
  }

  recomputeEffectiveTags(opts?: {
    macs?: string[];
    onlineApIds?: Set<string>;
    nowMs?: number;
    pruneOrphanedUnbound?: boolean;
  }): void {
    const nowMs = opts?.nowMs ?? Date.now();
    const aps = this.listAccessPoints();
    const apMap = new Map(aps.map((a) => [a.id, a]));
    const bindings = new Map(
      (this.db.prepare('SELECT * FROM display_bindings').all() as unknown as BindingRow[]).map((b) => [b.mac, b])
    );
    const existingTags = new Map(this.listTagCache().map((t) => [t.mac, t]));

    const allObs = this.listAllObservations();
    const obsByMac = new Map<string, ApTagObservationRow[]>();
    for (const obs of allObs) {
      const mac = normalizeMac(obs.mac);
      const list = obsByMac.get(mac);
      if (list) list.push(obs);
      else obsByMac.set(mac, [obs]);
    }

    let candidateMacs: string[];
    if (opts?.macs) {
      candidateMacs = Array.from(new Set(opts.macs.map(normalizeMac).filter(Boolean)));
    } else {
      const union = new Set<string>();
      for (const m of obsByMac.keys()) union.add(m);
      for (const m of existingTags.keys()) union.add(m);
      candidateMacs = Array.from(union);
    }

    const triggeredMacs = new Set<string>();
    if (opts?.pruneOrphanedUnbound) {
      const activeIds = new Set(
        this.listTriggerRows()
          .filter((r) => r.active !== 0)
          .map((r) => r.id)
      );
      for (const b of bindings.values()) {
        const refs = this.parseTriggerBindings(b.trigger_bindings_json);
        if (refs.some((r) => activeIds.has(r.triggerId))) {
          triggeredMacs.add(normalizeMac(b.mac));
        }
      }
      const stateMacs = this.db
        .prepare('SELECT mac FROM tag_trigger_state')
        .all() as Array<{ mac: string }>;
      for (const s of stateMacs) triggeredMacs.add(normalizeMac(s.mac));
    }

    const upsertTagStmt = this.db.prepare(`
      INSERT INTO tag_cache (
        mac, alias, hw_type, type_name, width, height, hw_color, bpp, buf_rot,
        capabilities, ap_rotate, ap_lut, ap_invert, pull_interval_sec, effective_pull_sec, battery_mv, rssi, lqi,
        temperature, ap_hash, pending, last_seen, synced_at, active_ap_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(mac) DO UPDATE SET
        alias = excluded.alias,
        hw_type = excluded.hw_type,
        type_name = excluded.type_name,
        width = excluded.width,
        height = excluded.height,
        hw_color = excluded.hw_color,
        bpp = excluded.bpp,
        buf_rot = excluded.buf_rot,
        capabilities = excluded.capabilities,
        ap_rotate = excluded.ap_rotate,
        ap_lut = excluded.ap_lut,
        ap_invert = excluded.ap_invert,
        pull_interval_sec = excluded.pull_interval_sec,
        effective_pull_sec = excluded.effective_pull_sec,
        battery_mv = excluded.battery_mv,
        rssi = excluded.rssi,
        lqi = excluded.lqi,
        temperature = excluded.temperature,
        ap_hash = excluded.ap_hash,
        pending = excluded.pending,
        last_seen = excluded.last_seen,
        synced_at = excluded.synced_at,
        active_ap_id = excluded.active_ap_id
    `);
    const updateActiveApStmt = this.db.prepare('UPDATE tag_cache SET active_ap_id = ? WHERE mac = ?');
    const deleteTagStmt = this.db.prepare('DELETE FROM tag_cache WHERE mac = ?');

    const sortFreshest = (list: ApTagObservationRow[]): ApTagObservationRow[] => {
      return [...list].sort((a, b) => {
        const ageA =
          a.estimated_last_seen_ms > 0 ? Math.max(0, (nowMs - a.estimated_last_seen_ms) / 1000) : Number.POSITIVE_INFINITY;
        const ageB =
          b.estimated_last_seen_ms > 0 ? Math.max(0, (nowMs - b.estimated_last_seen_ms) / 1000) : Number.POSITIVE_INFINITY;
        if (Number.isFinite(ageA) && Number.isFinite(ageB)) {
          if (Math.abs(ageA - ageB) > 15) return ageA - ageB;
        } else if (Number.isFinite(ageA) !== Number.isFinite(ageB)) {
          return Number.isFinite(ageA) ? -1 : 1;
        }
        if (opts?.onlineApIds) {
          const onA = opts.onlineApIds.has(a.ap_id) ? 1 : 0;
          const onB = opts.onlineApIds.has(b.ap_id) ? 1 : 0;
          if (onA !== onB) return onB - onA;
        }
        if (a.rssi !== b.rssi) return b.rssi - a.rssi;
        if (a.lqi !== b.lqi) return b.lqi - a.lqi;
        const apA = apMap.get(a.ap_id);
        const apB = apMap.get(b.ap_id);
        const sortA = apA?.sort_order ?? 0;
        const sortB = apB?.sort_order ?? 0;
        if (sortA !== sortB) return sortA - sortB;
        return a.ap_id.localeCompare(b.ap_id);
      });
    };

    const writeTagFromObs = (obs: ApTagObservationRow, activeApId: string) => {
      upsertTagStmt.run(
        obs.mac,
        obs.alias,
        obs.hw_type,
        obs.type_name,
        obs.width,
        obs.height,
        obs.hw_color,
        obs.bpp,
        obs.buf_rot,
        obs.capabilities,
        obs.ap_rotate,
        obs.ap_lut,
        obs.ap_invert,
        obs.pull_interval_sec ?? 0,
        obs.effective_pull_sec ?? 40,
        obs.battery_mv,
        obs.rssi,
        obs.lqi,
        obs.temperature,
        obs.ap_hash,
        obs.pending,
        obs.last_seen,
        obs.synced_at,
        activeApId
      );
    };

    for (const mac of candidateMacs) {
      const binding = bindings.get(mac);
      const obsList = obsByMac.get(mac) ?? [];

      if (binding?.pinned_ap_id && apMap.has(binding.pinned_ap_id)) {
        const pinnedApId = binding.pinned_ap_id;
        const pinnedObs = obsList.find((o) => o.ap_id === pinnedApId);
        if (pinnedObs) {
          writeTagFromObs(pinnedObs, pinnedApId);
        } else if (existingTags.has(mac)) {
          updateActiveApStmt.run(pinnedApId, mac);
        } else if (obsList.length > 0) {
          writeTagFromObs(sortFreshest(obsList)[0], pinnedApId);
        }
        continue;
      }

      const enabledObs = obsList.filter((o) => {
        const ap = apMap.get(o.ap_id);
        return ap && ap.enabled !== 0;
      });

      if (enabledObs.length > 0) {
        const winner = sortFreshest(enabledObs)[0];
        writeTagFromObs(winner, winner.ap_id);
      } else {
        const hasBindingOrTrig = Boolean(binding?.layout_id) || triggeredMacs.has(mac);
        if (opts?.pruneOrphanedUnbound && !hasBindingOrTrig) {
          deleteTagStmt.run(mac);
        } else if (existingTags.has(mac)) {
          updateActiveApStmt.run(null, mac);
        }
      }
    }
  }

  // ── Tag Cache & Display Bindings ──────────────────────────────────────

  upsertTagCache(tags: ApSyncedTag[], apId?: string): void {
    const targetAp = (apId ? this.getAccessPoint(apId) : undefined) ?? this.listAccessPoints()[0];
    if (!targetAp) return;
    const nowMs = Date.now();
    const affected = this.replaceApTagObservations(targetAp.id, tags, {
      apEpoch: Math.floor(nowMs / 1000),
      syncedAtMs: nowMs,
      pruneMissing: false,
    });
    if (affected.length > 0) {
      this.recomputeEffectiveTags({ macs: affected, nowMs });
    }
  }

  listTagCache(): TagCacheRow[] {
    return this.db
      .prepare("SELECT * FROM tag_cache ORDER BY CASE WHEN alias != '' THEN alias ELSE mac END ASC")
      .all() as unknown as TagCacheRow[];
  }

  getTagCache(mac: string): TagCacheRow | undefined {
    return this.db.prepare('SELECT * FROM tag_cache WHERE mac = ?').get(normalizeMac(mac)) as unknown as
      | TagCacheRow
      | undefined;
  }

  listBindingRows(): BindingRow[] {
    return this.db.prepare('SELECT * FROM display_bindings ORDER BY mac ASC').all() as unknown as BindingRow[];
  }

  getBindingRow(mac: string): BindingRow | undefined {
    return this.db.prepare('SELECT * FROM display_bindings WHERE mac = ?').get(normalizeMac(mac)) as unknown as
      | BindingRow
      | undefined;
  }

  listBindingsForLayout(layoutId: string, onlyEnabled = true): BindingRow[] {
    const sql = onlyEnabled
      ? 'SELECT * FROM display_bindings WHERE layout_id = ? AND enabled = 1 ORDER BY mac ASC'
      : 'SELECT * FROM display_bindings WHERE layout_id = ? ORDER BY mac ASC';
    return this.db.prepare(sql).all(layoutId) as unknown as BindingRow[];
  }

  parseSchedule(rawJson: string | null | undefined): ScheduleConfig {
    const defaultTz = this.getSettings().timezone || DEFAULT_TIMEZONE;
    if (!rawJson || rawJson === '{}') {
      return { ...DEFAULT_TAG_SCHEDULE, timezone: defaultTz };
    }
    try {
      return normalizeScheduleConfig(JSON.parse(rawJson), defaultTz);
    } catch {
      return { ...DEFAULT_TAG_SCHEDULE, timezone: defaultTz };
    }
  }

  parseTriggerBindings(rawJson: string | null | undefined): TagTriggerBindingDto[] {
    const defaultTz = this.getSettings().timezone || DEFAULT_TIMEZONE;
    if (!rawJson || rawJson === '[]') return [];
    try {
      return normalizeTagTriggerBindings(JSON.parse(rawJson), defaultTz);
    } catch {
      return [];
    }
  }

  private removeBindingReferences(filter: { layoutId?: string; triggerId?: string }): void {
    const now = new Date().toISOString();
    const upd = this.db.prepare(
      'UPDATE display_bindings SET trigger_bindings_json = ?, updated_at = ? WHERE mac = ?'
    );
    for (const row of this.listBindingRows()) {
      const refs = this.parseTriggerBindings(row.trigger_bindings_json);
      let changed = false;
      const next: TagTriggerBindingDto[] = [];
      for (const r of refs) {
        if (filter.triggerId && r.triggerId === filter.triggerId) {
          changed = true;
          continue;
        }
        if (filter.layoutId && r.layoutId === filter.layoutId) {
          changed = true;
          const updated = { ...r, layoutId: null };
          if (triggerBindingHasAnyOverride(updated)) {
            next.push(updated);
          }
          continue;
        }
        next.push(r);
      }
      if (changed) {
        upd.run(JSON.stringify(next), now, row.mac);
      }
    }
  }

  updateTagCachePullInterval(rawMac: string, pullIntervalSec: number): void {
    const mac = normalizeMac(rawMac);
    const val = pullIntervalSec <= 0 ? 0 : Math.max(5, Math.min(86400, Math.round(pullIntervalSec)));
    this.db
      .prepare('UPDATE tag_cache SET pull_interval_sec = ?, effective_pull_sec = CASE WHEN ? > 0 THEN ? ELSE effective_pull_sec END WHERE mac = ?')
      .run(val, val, val, mac);
    this.db
      .prepare('UPDATE ap_tag_observations SET pull_interval_sec = ?, effective_pull_sec = CASE WHEN ? > 0 THEN ? ELSE effective_pull_sec END WHERE mac = ?')
      .run(val, val, val, mac);
  }

  getDefaultBindingDto(mac: string): DisplayBindingDto {
    const tz = this.getSettings().timezone || DEFAULT_TIMEZONE;
    return {
      mac: normalizeMac(mac),
      layoutId: null,
      enabled: true,
      schedule: { ...DEFAULT_TAG_SCHEDULE, timezone: tz },
      triggerBindings: [],
      colorMode: 'inherit',
      rotate: 0,
      lut: 1,
      dither: 0,
      invert: false,
      checkinIntervalSec: -1,
      selectiveMode: 'auto',
      selectiveFullInterval: 10,
      livePushEnabled: false,
      livePushCooldownSec: 60,
      pinnedApId: null,
      lastPushedApId: null,
      lastPushedContentHash: null,
      lastPushedBitmapHash: null,
      lastPushedAt: null,
      lastPushBytes: null,
      lastPushFormat: null,
      lastPushError: null,
      updatedAt: new Date(0).toISOString(),
    };
  }

  toBindingDto(row: BindingRow): DisplayBindingDto {
    return {
      mac: row.mac,
      layoutId: row.layout_id,
      enabled: row.enabled !== 0,
      schedule: this.parseSchedule(row.schedule_json),
      triggerBindings: this.parseTriggerBindings(row.trigger_bindings_json),
      colorMode: normalizeColorMode(row.color_mode),
      rotate: normalizeRotation(row.rotate, 0),
      lut: normalizeLut(row.lut, 1),
      dither: normalizeDither(row.dither, 0),
      invert: row.invert !== 0,
      checkinIntervalSec: normalizeCheckinIntervalSec(row.checkin_interval_sec, -1),
      selectiveMode: normalizeSelectiveMode(row.selective_mode),
      selectiveFullInterval: normalizeSelectiveFullInterval(row.selective_full_interval, 10),
      livePushEnabled: row.live_push_enabled !== 0,
      livePushCooldownSec: normalizeLivePushCooldownSec(row.live_push_cooldown_sec, 60),
      pinnedApId: row.pinned_ap_id ?? null,
      lastPushedApId: row.last_pushed_ap_id ?? null,
      lastPushedContentHash: row.last_pushed_content_hash,
      lastPushedBitmapHash: row.last_pushed_bitmap_hash,
      lastPushedAt: row.last_pushed_at,
      lastPushBytes: row.last_push_bytes,
      lastPushFormat: row.last_push_format,
      lastPushError: row.last_push_error,
      updatedAt: row.updated_at,
    };
  }

  upsertBinding(
    rawMac: string,
    patch: {
      layoutId?: string | null;
      enabled?: boolean;
      schedule?: ScheduleConfig;
      triggerBindings?: TagTriggerBindingDto[];
      colorMode?: ColorOverride;
      rotate?: Rotation;
      lut?: number;
      dither?: DitherMode;
      invert?: boolean;
      checkinIntervalSec?: number;
      selectiveMode?: SelectiveRefreshMode;
      selectiveFullInterval?: number;
      livePushEnabled?: boolean;
      livePushCooldownSec?: number;
      pinnedApId?: string | null;
    }
  ): DisplayBindingDto {
    const mac = normalizeMac(rawMac);
    const existing = this.getBindingRow(mac);
    const now = new Date().toISOString();
    const defaultTz = this.getSettings().timezone || DEFAULT_TIMEZONE;

    let nextPinnedApId = existing?.pinned_ap_id ?? null;
    if (patch.pinnedApId !== undefined) {
      const cleaned = typeof patch.pinnedApId === 'string' ? patch.pinnedApId.trim() : '';
      if (cleaned) {
        if (!this.getAccessPoint(cleaned)) {
          throw new Error(`Access Point not found: ${cleaned}`);
        }
        nextPinnedApId = cleaned;
      } else {
        nextPinnedApId = null;
      }
    }

    const nextSchedule =
      patch.schedule !== undefined
        ? normalizeScheduleConfig(patch.schedule, defaultTz)
        : this.parseSchedule(existing?.schedule_json);

    let nextTriggerBindings = this.parseTriggerBindings(existing?.trigger_bindings_json);
    if (patch.triggerBindings !== undefined) {
      const normalized = normalizeTagTriggerBindings(patch.triggerBindings, defaultTz);
      for (const entry of normalized) {
        if (!this.getTriggerRow(entry.triggerId)) {
          throw new Error(`Trigger not found: ${entry.triggerId}`);
        }
        if (entry.layoutId && !this.getLayoutRow(entry.layoutId)) {
          throw new Error(`Layout not found: ${entry.layoutId}`);
        }
      }
      nextTriggerBindings = normalized;
    }

    const next = {
      layoutId: patch.layoutId !== undefined ? patch.layoutId : (existing?.layout_id ?? null),
      enabled: patch.enabled !== undefined ? patch.enabled : (existing ? existing.enabled !== 0 : true),
      colorMode: normalizeColorMode(patch.colorMode !== undefined ? patch.colorMode : existing?.color_mode),
      rotate: normalizeRotation(patch.rotate !== undefined ? patch.rotate : existing?.rotate, 0),
      lut: normalizeLut(patch.lut !== undefined ? patch.lut : existing?.lut, 1),
      dither: normalizeDither(patch.dither !== undefined ? patch.dither : existing?.dither, 0),
      invert: patch.invert !== undefined ? patch.invert : (existing ? existing.invert !== 0 : false),
      checkinIntervalSec: normalizeCheckinIntervalSec(
        patch.checkinIntervalSec !== undefined ? patch.checkinIntervalSec : existing?.checkin_interval_sec,
        -1
      ),
      livePushEnabled:
        patch.livePushEnabled !== undefined
          ? patch.livePushEnabled
          : (existing ? existing.live_push_enabled !== 0 : false),
      livePushCooldownSec: normalizeLivePushCooldownSec(
        patch.livePushCooldownSec !== undefined
          ? patch.livePushCooldownSec
          : existing?.live_push_cooldown_sec,
        60
      ),
    };
    const nextSelectiveMode = normalizeSelectiveMode(
      patch.selectiveMode !== undefined ? patch.selectiveMode : existing?.selective_mode
    );
    const nextSelectiveFullInterval = normalizeSelectiveFullInterval(
      patch.selectiveFullInterval !== undefined
        ? patch.selectiveFullInterval
        : existing?.selective_full_interval,
      10
    );
    const settingsHash = computeBindingSettingsHash(next);

    this.db
      .prepare(
        `INSERT INTO display_bindings (
          mac, layout_id, enabled, schedule_json, trigger_bindings_json,
          color_mode, rotate, lut, dither, invert, checkin_interval_sec,
          selective_mode, selective_full_interval,
          live_push_enabled, live_push_cooldown_sec, pinned_ap_id, settings_hash, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(mac) DO UPDATE SET
          layout_id = excluded.layout_id,
          enabled = excluded.enabled,
          schedule_json = excluded.schedule_json,
          trigger_bindings_json = excluded.trigger_bindings_json,
          color_mode = excluded.color_mode,
          rotate = excluded.rotate,
          lut = excluded.lut,
          dither = excluded.dither,
          invert = excluded.invert,
          checkin_interval_sec = excluded.checkin_interval_sec,
          selective_mode = excluded.selective_mode,
          selective_full_interval = excluded.selective_full_interval,
          live_push_enabled = excluded.live_push_enabled,
          live_push_cooldown_sec = excluded.live_push_cooldown_sec,
          pinned_ap_id = excluded.pinned_ap_id,
          settings_hash = excluded.settings_hash,
          updated_at = excluded.updated_at`
      )
      .run(
        mac,
        next.layoutId,
        next.enabled ? 1 : 0,
        JSON.stringify(nextSchedule),
        JSON.stringify(nextTriggerBindings),
        next.colorMode,
        next.rotate,
        next.lut,
        next.dither,
        next.invert ? 1 : 0,
        next.checkinIntervalSec,
        nextSelectiveMode,
        nextSelectiveFullInterval,
        next.livePushEnabled ? 1 : 0,
        next.livePushCooldownSec,
        nextPinnedApId,
        settingsHash,
        now
      );

    return this.toBindingDto(this.getBindingRow(mac)!);
  }

  recordBindingPushSuccess(
    rawMac: string,
    opts: {
      apId?: string | null;
      contentHash: string;
      bitmapHash: string;
      bytes: number;
      formatLabel: string;
      pushedAt: string;
      settingsHash: string;
    }
  ): void {
    const mac = normalizeMac(rawMac);
    const existing = this.getBindingRow(mac);
    if (!existing) {
      this.upsertBinding(mac, {});
    }
    this.db
      .prepare(
        `UPDATE display_bindings
         SET last_pushed_ap_id = COALESCE(?, last_pushed_ap_id),
             last_pushed_content_hash = ?,
             last_pushed_bitmap_hash = ?,
             last_pushed_at = ?,
             last_push_bytes = ?,
             last_push_format = ?,
             last_push_error = NULL,
             settings_hash = ?,
             updated_at = ?
         WHERE mac = ?`
      )
      .run(
        opts.apId ?? null,
        opts.contentHash,
        opts.bitmapHash,
        opts.pushedAt,
        opts.bytes,
        opts.formatLabel,
        opts.settingsHash,
        opts.pushedAt,
        mac
      );
  }

  recordBindingPushError(rawMac: string, errorMsg: string): void {
    const mac = normalizeMac(rawMac);
    const existing = this.getBindingRow(mac);
    if (!existing) {
      this.upsertBinding(mac, {});
    }
    this.db
      .prepare('UPDATE display_bindings SET last_push_error = ?, updated_at = ? WHERE mac = ?')
      .run(errorMsg, new Date().toISOString(), mac);
  }

  // ── Image Blobs & Display Image History ───────────────────────────────

  getImageBlob(payloadHash: string): ImageBlobRow | undefined {
    return this.db
      .prepare('SELECT * FROM image_blobs WHERE payload_hash = ?')
      .get(payloadHash.toLowerCase()) as unknown as ImageBlobRow | undefined;
  }

  insertImageBlobIgnore(row: ImageBlobRow): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO image_blobs (
          payload_hash, datatype, format_label, payload_bytes, raw_bytes,
          width, height, color_mode, rotate, dither, invert,
          plugin_id, content_hash, bin_path, png_path, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.payload_hash,
        row.datatype,
        row.format_label,
        row.payload_bytes,
        row.raw_bytes,
        row.width,
        row.height,
        row.color_mode,
        row.rotate,
        row.dither,
        row.invert,
        row.plugin_id,
        row.content_hash,
        row.bin_path,
        row.png_path,
        row.created_at
      );
  }

  insertDisplayImageHistory(entry: {
    mac: string;
    layoutId: string | null;
    sourceLabel: string;
    apId?: string | null;
    payloadHash: string;
    contentHash: string;
    trigger: string;
    lut: number;
    pushedAt: string;
  }): number {
    const res = this.db
      .prepare(
        `INSERT INTO display_image_history (
          mac, layout_id, source_label, ap_id, payload_hash, content_hash, trigger, lut, pushed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        normalizeMac(entry.mac),
        entry.layoutId,
        entry.sourceLabel,
        entry.apId ?? null,
        entry.payloadHash.toLowerCase(),
        entry.contentHash,
        entry.trigger,
        entry.lut,
        entry.pushedAt
      );
    return Number(res.lastInsertRowid);
  }

  countDisplayImageHistory(rawMac: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM display_image_history WHERE mac = ?')
      .get(normalizeMac(rawMac)) as { cnt: number };
    return row.cnt;
  }

  getLatestDisplayImageHash(rawMac: string): string | null {
    const row = this.db
      .prepare('SELECT payload_hash FROM display_image_history WHERE mac = ? ORDER BY pushed_at DESC, id DESC LIMIT 1')
      .get(normalizeMac(rawMac)) as { payload_hash: string } | undefined;
    return row?.payload_hash ?? null;
  }

  countConsecutiveSelectivePushes(rawMac: string, maxCount = 10): number {
    const rows = this.db
      .prepare(
        `SELECT b.datatype
         FROM display_image_history h
         JOIN image_blobs b ON b.payload_hash = h.payload_hash
         WHERE h.mac = ?
         ORDER BY h.pushed_at DESC, h.id DESC
         LIMIT ?`
      )
      .all(normalizeMac(rawMac), maxCount) as Array<{ datatype: number }>;
    let count = 0;
    for (const r of rows) {
      if (r.datatype === 0x32) count++;
      else break;
    }
    return count;
  }

  listDisplayImageHistory(rawMac: string, limit = 50): ImageHistoryItemDto[] {
    const rows = this.db
      .prepare(
        `SELECT h.*, ap.name AS ap_name, b.datatype, b.format_label, b.payload_bytes, b.raw_bytes,
                b.width, b.height, b.color_mode, b.rotate, b.dither, b.invert,
                b.plugin_id AS blob_source_label, b.content_hash AS blob_content_hash, b.created_at AS blob_created_at
         FROM display_image_history h
         JOIN image_blobs b ON b.payload_hash = h.payload_hash
         LEFT JOIN access_points ap ON ap.id = h.ap_id
         WHERE h.mac = ?
         ORDER BY h.pushed_at DESC, h.id DESC
         LIMIT ?`
      )
      .all(normalizeMac(rawMac), limit) as unknown as Array<
      {
        id: number;
        mac: string;
        layout_id: string | null;
        source_label: string;
        ap_id: string | null;
        ap_name: string | null;
        payload_hash: string;
        content_hash: string;
        trigger: string;
        lut: number;
        pushed_at: string;
      } & ImageBlobRow & { blob_source_label: string; blob_content_hash: string; blob_created_at: string }
    >;

    return rows.map((r) => ({
      id: r.id,
      mac: r.mac,
      layoutId: r.layout_id,
      sourceLabel: r.source_label,
      apId: r.ap_id ?? null,
      apName: r.ap_name ?? r.ap_id ?? null,
      payloadHash: r.payload_hash,
      contentHash: r.content_hash,
      trigger: r.trigger,
      lut: r.lut,
      pushedAt: r.pushed_at,
      blob: {
        payloadHash: r.payload_hash,
        datatype: r.datatype,
        formatLabel: r.format_label,
        payloadBytes: r.payload_bytes,
        rawBytes: r.raw_bytes,
        width: r.width,
        height: r.height,
        colorMode: r.color_mode,
        rotate: r.rotate,
        dither: r.dither,
        invert: r.invert !== 0,
        sourceLabel: r.blob_source_label,
        contentHash: r.blob_content_hash,
        createdAt: r.blob_created_at,
        pngUrl: `/api/images/${r.payload_hash}.png`,
        binUrl: `/api/images/${r.payload_hash}.bin`,
      },
    }));
  }

  toBlobMetaDto(row: ImageBlobRow): ImageBlobMetaDto {
    return {
      payloadHash: row.payload_hash,
      datatype: row.datatype,
      formatLabel: row.format_label,
      payloadBytes: row.payload_bytes,
      rawBytes: row.raw_bytes,
      width: row.width,
      height: row.height,
      colorMode: row.color_mode,
      rotate: row.rotate,
      dither: row.dither,
      invert: row.invert !== 0,
      sourceLabel: row.plugin_id,
      contentHash: row.content_hash,
      createdAt: row.created_at,
      pngUrl: `/api/images/${row.payload_hash}.png`,
      binUrl: `/api/images/${row.payload_hash}.bin`,
    };
  }

  // ── Run History ───────────────────────────────────────────────────────

  insertRunHistory(entry: {
    layoutId: string;
    trigger: string;
    startedAt: string;
    finishedAt: string;
    status: 'ok' | 'unchanged' | 'partial' | 'error';
    contentHash: string | null;
    summary: string | null;
    displaysEvaluated: number;
    displaysPushed: number;
    displaysSkipped: number;
    details: RunDisplayDetailDto[];
  }): number {
    const res = this.db
      .prepare(
        `INSERT INTO run_history (
          layout_id, trigger, started_at, finished_at, status, content_hash,
          summary, displays_evaluated, displays_pushed, displays_skipped, details_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.layoutId,
        entry.trigger,
        entry.startedAt,
        entry.finishedAt,
        entry.status,
        entry.contentHash,
        entry.summary,
        entry.displaysEvaluated,
        entry.displaysPushed,
        entry.displaysSkipped,
        JSON.stringify(entry.details)
      );
    return Number(res.lastInsertRowid);
  }

  listRunHistory(limit = 50, layoutId?: string): RunHistoryDto[] {
    const sql = layoutId
      ? `SELECT r.*, l.name AS layout_name
         FROM run_history r
         LEFT JOIN layouts l ON l.id = r.layout_id
         WHERE r.layout_id = ?
         ORDER BY r.started_at DESC, r.id DESC
         LIMIT ?`
      : `SELECT r.*, l.name AS layout_name
         FROM run_history r
         LEFT JOIN layouts l ON l.id = r.layout_id
         ORDER BY r.started_at DESC, r.id DESC
         LIMIT ?`;
    const rows = (layoutId
      ? this.db.prepare(sql).all(layoutId, limit)
      : this.db.prepare(sql).all(limit)) as unknown as Array<{
      id: number;
      layout_id: string;
      layout_name: string | null;
      trigger: string;
      started_at: string;
      finished_at: string | null;
      status: 'ok' | 'unchanged' | 'partial' | 'error';
      content_hash: string | null;
      summary: string | null;
      displays_evaluated: number;
      displays_pushed: number;
      displays_skipped: number;
      details_json: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      layoutId: r.layout_id,
      layoutName: r.layout_name ?? r.layout_id,
      trigger: r.trigger,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      status: r.status,
      contentHash: r.content_hash,
      summary: r.summary,
      displaysEvaluated: r.displays_evaluated,
      displaysPushed: r.displays_pushed,
      displaysSkipped: r.displays_skipped,
      details: JSON.parse(r.details_json || '[]') as RunDisplayDetailDto[],
    }));
  }

  // ── Retention & Daily Cleanup ─────────────────────────────────────────

  pruneRunHistoryOlderThan(cutoffIso: string): number {
    const res = this.db.prepare('DELETE FROM run_history WHERE started_at < ?').run(cutoffIso);
    return Number(res.changes);
  }

  pruneDisplayImageHistory(maxPerDisplay: number): number {
    const limit = Math.max(0, Math.floor(maxPerDisplay));
    const res = this.db
      .prepare(
        `DELETE FROM display_image_history
         WHERE id IN (
           SELECT id FROM (
             SELECT id, ROW_NUMBER() OVER (PARTITION BY mac ORDER BY pushed_at DESC, id DESC) AS rn
             FROM display_image_history
           )
           WHERE rn > ?
         )`
      )
      .run(limit);
    return Number(res.changes);
  }

  pruneLayoutDisplayedContent(maxPerLayout: number): number {
    const limit = Math.max(0, Math.floor(maxPerLayout));
    const res = this.db
      .prepare(
        `DELETE FROM layout_displayed_content
         WHERE id IN (
           SELECT id FROM (
             SELECT id, ROW_NUMBER() OVER (PARTITION BY layout_id ORDER BY displayed_at DESC, id DESC) AS rn
             FROM layout_displayed_content
           )
           WHERE rn > ?
         )`
      )
      .run(limit);
    return Number(res.changes);
  }

  pruneEmptyOldLayoutVersions(): Array<{ layout_id: string; version: number; tree_json: string }> {
    this.db.exec('BEGIN;');
    try {
      const candidates = this.db
        .prepare(
          `SELECT lv.layout_id, lv.version, lv.tree_json
           FROM layout_versions lv
           JOIN layouts l ON l.id = lv.layout_id
           WHERE lv.version != l.version
             AND NOT EXISTS (
               SELECT 1
               FROM layout_displayed_content c
               WHERE c.layout_id = lv.layout_id
                 AND c.layout_version = lv.version
             )`
        )
        .all() as Array<{ layout_id: string; version: number; tree_json: string }>;

      const delStmt = this.db.prepare(
        'DELETE FROM layout_versions WHERE layout_id = ? AND version = ?'
      );
      for (const row of candidates) {
        delStmt.run(row.layout_id, row.version);
      }
      this.db.exec('COMMIT;');
      return candidates;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  pruneUnreferencedImageBlobs(): Array<{
    payload_hash: string;
    bin_path: string;
    png_path: string;
  }> {
    this.db.exec('BEGIN;');
    try {
      const orphans = this.db
        .prepare(
          `SELECT b.payload_hash, b.bin_path, b.png_path
           FROM image_blobs b
           WHERE NOT EXISTS (
             SELECT 1 FROM display_image_history h WHERE h.payload_hash = b.payload_hash
           )
           AND NOT EXISTS (
             SELECT 1 FROM layout_displayed_content c WHERE c.payload_hash = b.payload_hash
           )
           AND NOT EXISTS (
             SELECT 1 FROM tag_trigger_state s
             WHERE s.pre_trigger_blob_hash IS NOT NULL AND s.pre_trigger_blob_hash != '' AND s.pre_trigger_blob_hash = b.payload_hash
           )
           AND NOT EXISTS (
             SELECT 1 FROM tag_trigger_state s
             WHERE s.last_pushed_bitmap_hash IS NOT NULL AND s.last_pushed_bitmap_hash != '' AND s.last_pushed_bitmap_hash = b.payload_hash
           )
           AND NOT EXISTS (
             SELECT 1 FROM display_bindings db
             WHERE db.last_pushed_bitmap_hash IS NOT NULL AND db.last_pushed_bitmap_hash != '' AND db.last_pushed_bitmap_hash = b.payload_hash
           )`
        )
        .all() as Array<{ payload_hash: string; bin_path: string; png_path: string }>;

      const delStmt = this.db.prepare('DELETE FROM image_blobs WHERE payload_hash = ?');
      for (const row of orphans) {
        delStmt.run(row.payload_hash);
      }
      this.db.exec('COMMIT;');
      return orphans;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  listImageBlobHashes(): Set<string> {
    const rows = this.db
      .prepare('SELECT payload_hash FROM image_blobs')
      .all() as Array<{ payload_hash: string }>;
    return new Set(rows.map((r) => r.payload_hash.toLowerCase()));
  }
}
