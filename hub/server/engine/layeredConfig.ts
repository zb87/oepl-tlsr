import type {
  ColorOverride,
  DitherMode,
  Rotation,
  ScheduleConfig,
  TagTriggerBindingDto,
  TriggerSource,
} from '../../shared/types.js';
import type { BindingRow, TriggerRow } from '../db.js';
import {
  normalizeCheckinIntervalSec,
  normalizeColorMode,
  normalizeDither,
  normalizeLivePushCooldownSec,
  normalizeLut,
  normalizeRotation,
} from '../db.js';

export interface EffectiveTagConfig {
  layoutId: string | null;
  schedule: ScheduleConfig | null;
  colorMode: ColorOverride;
  rotate: Rotation;
  lut: number;
  dither: DitherMode;
  invert: boolean;
  checkinIntervalSec: number;
  livePushEnabled: boolean;
  livePushCooldownSec: number;
  layoutOwnerTriggerId: string | null;
}

export interface AppliedTriggerLayer {
  trigger: TriggerRow;
  binding: TagTriggerBindingDto;
  overridesSummary: string[];
}

export interface ResolvedLayeredConfig {
  effective: EffectiveTagConfig;
  appliedTriggersAsc: AppliedTriggerLayer[];
  appliedTriggersDesc: AppliedTriggerLayer[];
  layoutOwnerTrigger: TriggerRow | null;
  hasAnyActiveTrigger: boolean;
  hasCheckinOverride: boolean;
  activeTriggerIds: string[];
  triggerOverridesSummaryById: Record<string, string[]>;
}

export function isTriggerExpired(row: Pick<TriggerRow, 'expires_at'>, nowMs = Date.now()): boolean {
  if (!row.expires_at) return false;
  const expMs = Date.parse(row.expires_at);
  return Number.isFinite(expMs) && expMs <= nowMs;
}

export function summarizeTriggerBindingOverrides(b: TagTriggerBindingDto): string[] {
  const parts: string[] = [];
  if (b.layoutId) parts.push('layout');
  if (b.scheduleMode === 'none') parts.push('pause schedule');
  else if (b.scheduleMode === 'custom' && b.schedule) parts.push('schedule');
  if (b.colorMode !== 'inherit') parts.push(`color:${b.colorMode}`);
  if (b.rotate !== null) parts.push(`rot:${b.rotate * 90}°`);
  if (b.lut !== null) parts.push(`lut:${b.lut}`);
  if (b.dither !== null) parts.push(`dither:${b.dither}`);
  if (b.invert !== null) parts.push(b.invert ? 'invert:on' : 'invert:off');
  if (b.checkinIntervalSec !== null && b.checkinIntervalSec >= 0) {
    parts.push(b.checkinIntervalSec === 0 ? 'check-in:AP' : `check-in:${b.checkinIntervalSec}s`);
  }
  if (b.livePushEnabled !== null) parts.push(b.livePushEnabled ? 'live:on' : 'live:off');
  if (b.livePushCooldownSec !== null && b.livePushCooldownSec > 0) {
    parts.push(`cooldown:${b.livePushCooldownSec}s`);
  }
  return parts;
}

export function resolveEffectiveTagConfig(params: {
  binding: BindingRow | undefined;
  baseSchedule: ScheduleConfig;
  triggerBindings: TagTriggerBindingDto[];
  allTriggers: TriggerRow[];
  layoutExists: (layoutId: string) => boolean;
  nowMs?: number;
}): ResolvedLayeredConfig {
  const nowMs = params.nowMs ?? Date.now();
  const binding = params.binding;

  const baseLayoutId = binding?.layout_id && params.layoutExists(binding.layout_id) ? binding.layout_id : null;
  const effective: EffectiveTagConfig = {
    layoutId: baseLayoutId,
    schedule: binding && binding.enabled !== 0 && baseLayoutId ? params.baseSchedule : null,
    colorMode: normalizeColorMode(binding?.color_mode),
    rotate: normalizeRotation(binding?.rotate, 0),
    lut: normalizeLut(binding?.lut, 1),
    dither: normalizeDither(binding?.dither, 0),
    invert: binding ? binding.invert !== 0 : false,
    checkinIntervalSec: normalizeCheckinIntervalSec(binding?.checkin_interval_sec, -1),
    livePushEnabled: binding ? binding.live_push_enabled !== 0 : false,
    livePushCooldownSec: normalizeLivePushCooldownSec(binding?.live_push_cooldown_sec, 60),
    layoutOwnerTriggerId: null,
  };

  if (params.triggerBindings.length === 0 || params.allTriggers.length === 0) {
    return {
      effective,
      appliedTriggersAsc: [],
      appliedTriggersDesc: [],
      layoutOwnerTrigger: null,
      hasAnyActiveTrigger: false,
      hasCheckinOverride: false,
      activeTriggerIds: [],
      triggerOverridesSummaryById: {},
    };
  }

  const bindingById = new Map<string, TagTriggerBindingDto>();
  for (const tb of params.triggerBindings) {
    bindingById.set(tb.triggerId, tb);
  }

  // Sort ASC by (priority ASC, activated_at ASC, id ASC) so higher priority / newer activation wins per field.
  const activeRows = params.allTriggers
    .filter((row) => row.active !== 0 && !isTriggerExpired(row, nowMs) && bindingById.has(row.id))
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      const actCmp = String(a.activated_at ?? '').localeCompare(String(b.activated_at ?? ''));
      if (actCmp !== 0) return actCmp;
      return a.id.localeCompare(b.id);
    });

  const appliedTriggersAsc: AppliedTriggerLayer[] = [];
  const triggerOverridesSummaryById: Record<string, string[]> = {};
  let layoutOwnerTrigger: TriggerRow | null = null;
  let hasCheckinOverride = false;

  for (const row of activeRows) {
    const tb = bindingById.get(row.id)!;
    const overridesSummary = summarizeTriggerBindingOverrides(tb);
    triggerOverridesSummaryById[row.id] = overridesSummary;
    appliedTriggersAsc.push({ trigger: row, binding: tb, overridesSummary });

    if (tb.layoutId && params.layoutExists(tb.layoutId)) {
      effective.layoutId = tb.layoutId;
      effective.layoutOwnerTriggerId = row.id;
      layoutOwnerTrigger = row;
    }
    if (tb.scheduleMode === 'none') {
      effective.schedule = null;
    } else if (tb.scheduleMode === 'custom' && tb.schedule) {
      effective.schedule = tb.schedule;
    }
    if (tb.colorMode !== 'inherit') {
      effective.colorMode = tb.colorMode;
    }
    if (tb.rotate !== null) {
      effective.rotate = tb.rotate;
    }
    if (tb.lut !== null) {
      effective.lut = tb.lut;
    }
    if (tb.dither !== null) {
      effective.dither = tb.dither;
    }
    if (tb.invert !== null) {
      effective.invert = tb.invert;
    }
    if (tb.checkinIntervalSec !== null && tb.checkinIntervalSec >= 0) {
      effective.checkinIntervalSec = tb.checkinIntervalSec;
      hasCheckinOverride = true;
    }
    if (tb.livePushEnabled !== null) {
      effective.livePushEnabled = tb.livePushEnabled;
    }
    if (tb.livePushCooldownSec !== null && tb.livePushCooldownSec > 0) {
      effective.livePushCooldownSec = normalizeLivePushCooldownSec(tb.livePushCooldownSec, 60);
    }
  }

  return {
    effective,
    appliedTriggersAsc,
    appliedTriggersDesc: [...appliedTriggersAsc].reverse(),
    layoutOwnerTrigger,
    hasAnyActiveTrigger: appliedTriggersAsc.length > 0,
    hasCheckinOverride,
    activeTriggerIds: appliedTriggersAsc.map((l) => l.trigger.id),
    triggerOverridesSummaryById,
  };
}

export function isValidTriggerSource(s: unknown): s is TriggerSource {
  return s === 'api' || s === 'plugin' || s === 'manual' || s === 'ha';
}
