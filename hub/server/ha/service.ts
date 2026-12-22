import { collectTileNodes, normalizeLayoutNode } from '../../shared/layoutTree.js';
import type { HaEntitySummaryDto, HaStatusDto, HaTestResultDto, TriggerHaRule } from '../../shared/types.js';
import { DEFAULT_HA_TOKEN, DEFAULT_HA_URL } from '../config.js';
import type { HubDatabase } from '../db.js';
import type { PluginFetchCache } from '../engine/fetchCache.js';
import type { HubRunner } from '../engine/runner.js';
import {
  extractHaLiveWatchRulesFromTile,
  shouldTriggerHaLivePush,
  type HaLiveWatchRule,
} from '../plugins/home-assistant/tiles.js';
import type { HaTodoItem } from '../plugins/sdk.js';
import {
  fetchHaStates,
  fetchHaTodoItems,
  haStateToSummary,
  normalizeHaBaseUrl,
  testHaConnection,
  toHaWsUrl,
} from './client.js';
import { evaluateHaRule } from './rules.js';
import type { HaConnectionConfig, HaEntityState, HaWebSocketLike } from './types.js';

export const HA_PLUGIN_ID = 'home-assistant';
export const TASKS_PLUGIN_ID = 'tasks';

interface TriggerRuleTracker {
  ruleKey: string;
  lastMatched: boolean | null;
  pendingActivateTimer: NodeJS.Timeout | null;
  pendingClearTimer: NodeJS.Timeout | null;
}

interface LiveWatchEntry {
  mac: string;
  rulesByEntity: Map<string, HaLiveWatchRule[]>;
  todoEntityIds: Set<string>;
  cooldownMs: number;
}

export interface HomeAssistantServiceOptions {
  wsFactory?: (url: string) => HaWebSocketLike;
  fetchImpl?: typeof fetch;
  enableAutoConnect?: boolean;
  nowFn?: () => number;
  coalesceMs?: number;
}

const WS_OPEN = 1;
const RECONNECT_DELAYS_MS = [2000, 4000, 8000, 16000, 30000, 60000];

export class HomeAssistantService {
  private readonly states = new Map<string, HaEntityState>();
  private readonly ruleTrackers = new Map<string, TriggerRuleTracker>();
  private readonly liveWatchByMac = new Map<string, LiveWatchEntry>();
  private readonly livePushTimers = new Map<string, NodeJS.Timeout>();
  private readonly livePushLastMs = new Map<string, number>();
  private readonly displayedBaselineByMac = new Map<string, Map<string, string>>();

  private ws: HaWebSocketLike | null = null;
  private wsIdSeq = 1;
  private connected = false;
  private connecting = false;
  private stopped = false;
  private authRejected = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private pongTimer: NodeJS.Timeout | null = null;
  private lastEventAt: string | null = null;
  private lastError: string | null = null;
  private haVersion: string | null = null;
  private statesFetchedAtMs = 0;
  private statesInFlight: Promise<Map<string, HaEntityState>> | null = null;
  private readonly wsFactory: (url: string) => HaWebSocketLike;
  private readonly fetchImpl: typeof fetch;
  private readonly nowFn: () => number;
  private readonly coalesceMs: number;

  constructor(
    private readonly db: HubDatabase,
    private readonly runner: HubRunner,
    private readonly fetchCache: PluginFetchCache,
    opts?: HomeAssistantServiceOptions
  ) {
    this.wsFactory =
      opts?.wsFactory ??
      ((url: string) => new WebSocket(url) as unknown as HaWebSocketLike);
    this.fetchImpl = opts?.fetchImpl ?? fetch;
    this.nowFn = opts?.nowFn ?? (() => Date.now());
    this.coalesceMs = opts?.coalesceMs ?? 500;
  }

  getConnectionConfig(): HaConnectionConfig {
    const saved = this.db.getPluginSettings(HA_PLUGIN_ID) ?? {};
    const rawUrl = typeof saved.baseUrl === 'string' && saved.baseUrl.trim() ? saved.baseUrl.trim() : DEFAULT_HA_URL;
    let baseUrl = '';
    try {
      baseUrl = rawUrl ? normalizeHaBaseUrl(rawUrl) : '';
    } catch {
      baseUrl = '';
    }
    const accessToken =
      typeof saved.accessToken === 'string' && saved.accessToken.trim()
        ? saved.accessToken.trim()
        : DEFAULT_HA_TOKEN;
    const rawCooldown = Number(saved.defaultLiveCooldownSec);
    const defaultLiveCooldownSec = Number.isFinite(rawCooldown)
      ? Math.max(5, Math.min(3600, Math.round(rawCooldown)))
      : 60;
    return { baseUrl, accessToken, defaultLiveCooldownSec };
  }

  getStatus(): HaStatusDto {
    const cfg = this.getConnectionConfig();
    return {
      configured: Boolean(cfg.baseUrl && cfg.accessToken),
      connected: this.connected,
      connecting: this.connecting,
      url: cfg.baseUrl,
      haVersion: this.haVersion,
      entityCount: this.states.size,
      lastEventAt: this.lastEventAt,
      lastError: this.lastError,
    };
  }

  getHaRuleMatched(triggerId: string): boolean | null {
    return this.ruleTrackers.get(triggerId)?.lastMatched ?? null;
  }

  start(): void {
    this.stopped = false;
    this.authRejected = false;
    this.rebuildLiveWatchIndex();
    this.connect();
  }

  reconnect(): void {
    this.stopped = false;
    this.authRejected = false;
    this.reconnectAttempt = 0;
    this.lastError = null;
    this.teardownSocket();
    this.connect();
  }

  onSettingsUpdated(): void {
    this.fetchCache.invalidatePlugin(HA_PLUGIN_ID);
    this.fetchCache.invalidatePlugin(TASKS_PLUGIN_ID);
    this.states.clear();
    this.statesFetchedAtMs = 0;
    this.haVersion = null;
    this.lastError = null;
    this.authRejected = false;
    this.reconnectAttempt = 0;
    this.rebuildLiveWatchIndex();
    if (!this.stopped) {
      this.teardownSocket();
      this.connect();
    }
  }

  shutdown(): void {
    this.stopped = true;
    this.teardownSocket();
    for (const tracker of this.ruleTrackers.values()) {
      if (tracker.pendingActivateTimer) clearTimeout(tracker.pendingActivateTimer);
      if (tracker.pendingClearTimer) clearTimeout(tracker.pendingClearTimer);
    }
    this.ruleTrackers.clear();
    for (const t of this.livePushTimers.values()) clearTimeout(t);
    this.livePushTimers.clear();
  }

  private teardownSocket(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
    this.connected = false;
    this.connecting = false;
    const prev = this.ws;
    this.ws = null;
    if (prev) {
      try {
        prev.close();
      } catch {
        // ignore close errors
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.authRejected || this.reconnectTimer) return;
    const cfg = this.getConnectionConfig();
    if (!cfg.baseUrl || !cfg.accessToken) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private connect(): void {
    if (this.stopped || this.authRejected) return;
    const cfg = this.getConnectionConfig();
    if (!cfg.baseUrl || !cfg.accessToken) {
      this.connected = false;
      this.connecting = false;
      this.lastError = null;
      return;
    }

    let wsUrl: string;
    try {
      wsUrl = toHaWsUrl(cfg.baseUrl);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      return;
    }

    this.connecting = true;
    this.connected = false;
    let socket: HaWebSocketLike;
    try {
      socket = this.wsFactory(wsUrl);
    } catch (err) {
      this.connecting = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      this.scheduleReconnect();
      return;
    }
    this.ws = socket;

    let statesReqId = 0;
    let pingId = 0;

    const sendJson = (payload: Record<string, unknown>) => {
      if (this.ws !== socket || socket.readyState !== WS_OPEN) return;
      try {
        socket.send(JSON.stringify(payload));
      } catch {
        // handled by close event
      }
    };

    const startHeartbeat = () => {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (this.ws !== socket || !this.connected) return;
        pingId = this.wsIdSeq++;
        sendJson({ id: pingId, type: 'ping' });
        if (this.pongTimer) clearTimeout(this.pongTimer);
        this.pongTimer = setTimeout(() => {
          if (this.ws === socket) {
            this.lastError = 'Home Assistant WebSocket heartbeat timeout';
            this.teardownSocket();
            this.scheduleReconnect();
          }
        }, 15_000);
        this.pongTimer.unref?.();
      }, 30_000);
      this.pingTimer.unref?.();
    };

    socket.addEventListener('message', (event) => {
      if (this.ws !== socket) return;
      let msg: Record<string, unknown>;
      try {
        const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '');
        msg = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = msg.type;
      if (type === 'auth_required') {
        if (typeof msg.ha_version === 'string') this.haVersion = msg.ha_version;
        sendJson({ type: 'auth', access_token: cfg.accessToken });
        return;
      }

      if (type === 'auth_invalid') {
        this.authRejected = true;
        this.connecting = false;
        this.connected = false;
        this.lastError = typeof msg.message === 'string' ? msg.message : 'Invalid Home Assistant access token';
        this.teardownSocket();
        return;
      }

      if (type === 'auth_ok') {
        if (typeof msg.ha_version === 'string') this.haVersion = msg.ha_version;
        this.connecting = false;
        this.connected = true;
        this.lastError = null;
        this.reconnectAttempt = 0;
        statesReqId = this.wsIdSeq++;
        sendJson({ id: statesReqId, type: 'get_states' });
        sendJson({ id: this.wsIdSeq++, type: 'subscribe_events', event_type: 'state_changed' });
        startHeartbeat();
        return;
      }

      if (type === 'pong') {
        if (this.pongTimer) {
          clearTimeout(this.pongTimer);
          this.pongTimer = null;
        }
        return;
      }

      if (type === 'result' && msg.id === statesReqId && msg.success && Array.isArray(msg.result)) {
        this.states.clear();
        for (const item of msg.result) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Partial<HaEntityState>;
          if (typeof rec.entity_id !== 'string' || !rec.entity_id) continue;
          this.states.set(rec.entity_id, {
            entity_id: rec.entity_id,
            state: String(rec.state ?? ''),
            attributes: rec.attributes && typeof rec.attributes === 'object' ? rec.attributes : {},
            last_changed: typeof rec.last_changed === 'string' ? rec.last_changed : undefined,
            last_updated: typeof rec.last_updated === 'string' ? rec.last_updated : undefined,
          });
        }
        this.statesFetchedAtMs = this.nowFn();
        this.lastEventAt = new Date(this.statesFetchedAtMs).toISOString();
        this.fetchCache.invalidatePlugin(HA_PLUGIN_ID);
        this.fetchCache.invalidatePlugin(TASKS_PLUGIN_ID);
        this.rebuildLiveWatchIndex();
        this.evaluateAllHaTriggers();
        return;
      }

      if (type === 'event' && msg.event && typeof msg.event === 'object') {
        const ev = msg.event as Record<string, unknown>;
        if (ev.event_type !== 'state_changed' || !ev.data || typeof ev.data !== 'object') return;
        const data = ev.data as Record<string, unknown>;
        const entityId = typeof data.entity_id === 'string' ? data.entity_id : '';
        if (!entityId) return;
        const newState = data.new_state as Partial<HaEntityState> | null | undefined;
        if (!newState || typeof newState !== 'object') {
          this.states.delete(entityId);
        } else {
          this.states.set(entityId, {
            entity_id: entityId,
            state: String(newState.state ?? ''),
            attributes: newState.attributes && typeof newState.attributes === 'object' ? newState.attributes : {},
            last_changed: typeof newState.last_changed === 'string' ? newState.last_changed : undefined,
            last_updated: typeof newState.last_updated === 'string' ? newState.last_updated : undefined,
          });
        }
        this.statesFetchedAtMs = this.nowFn();
        this.lastEventAt = new Date(this.statesFetchedAtMs).toISOString();
        this.fetchCache.invalidatePlugin(HA_PLUGIN_ID);
        if (entityId.startsWith('todo.')) {
          this.fetchCache.invalidatePlugin(TASKS_PLUGIN_ID);
        }
        this.onEntityStateChanged(entityId);
      }
    });

    socket.addEventListener('error', () => {
      if (this.ws !== socket) return;
      if (!this.lastError) {
        this.lastError = 'Home Assistant WebSocket connection error';
      }
    });

    socket.addEventListener('close', () => {
      if (this.ws !== socket) return;
      const wasAuthRejected = this.authRejected;
      this.teardownSocket();
      if (!wasAuthRejected && !this.stopped) {
        this.scheduleReconnect();
      }
    });
  }

  async testConnection(override?: { baseUrl?: string; accessToken?: string }): Promise<HaTestResultDto> {
    const saved = this.getConnectionConfig();
    const baseUrl =
      override?.baseUrl !== undefined && override.baseUrl.trim() !== '' ? override.baseUrl.trim() : saved.baseUrl;
    const accessToken =
      override?.accessToken !== undefined && override.accessToken.trim() !== ''
        ? override.accessToken.trim()
        : saved.accessToken;
    return testHaConnection(baseUrl, accessToken, { fetchImpl: this.fetchImpl });
  }

  async getStatesSnapshot(opts?: {
    baseUrl?: string;
    accessToken?: string;
    signal?: AbortSignal;
    forceRest?: boolean;
  }): Promise<Record<string, HaEntityState>> {
    const saved = this.getConnectionConfig();
    const hasOverrideUrl = Boolean(opts?.baseUrl && opts.baseUrl.trim() && opts.baseUrl.trim() !== saved.baseUrl);
    if (!opts?.forceRest && !hasOverrideUrl && this.connected && this.states.size > 0) {
      return Object.fromEntries(this.states.entries());
    }

    const baseUrl = (opts?.baseUrl && opts.baseUrl.trim()) || saved.baseUrl;
    const accessToken = (opts?.accessToken && opts.accessToken.trim()) || saved.accessToken;
    if (!baseUrl || !accessToken) {
      throw new Error('Home Assistant is not configured. Set Base URL and Access Token in Plugin Settings.');
    }

    if (!opts?.forceRest && !hasOverrideUrl && this.states.size > 0 && this.nowFn() - this.statesFetchedAtMs < 15_000) {
      return Object.fromEntries(this.states.entries());
    }

    if (!hasOverrideUrl && this.statesInFlight) {
      const m = await this.statesInFlight;
      return Object.fromEntries(m.entries());
    }

    const promise = fetchHaStates(baseUrl, accessToken, {
      signal: opts?.signal,
      fetchImpl: this.fetchImpl,
    });
    if (!hasOverrideUrl) {
      this.statesInFlight = promise;
    }
    try {
      const map = await promise;
      if (!hasOverrideUrl) {
        this.states.clear();
        for (const [k, v] of map.entries()) this.states.set(k, v);
        this.statesFetchedAtMs = this.nowFn();
      }
      return Object.fromEntries(map.entries());
    } finally {
      if (!hasOverrideUrl && this.statesInFlight === promise) {
        this.statesInFlight = null;
      }
    }
  }

  async searchEntities(opts?: { q?: string; domain?: string; limit?: number }): Promise<{
    connected: boolean;
    entities: HaEntitySummaryDto[];
  }> {
    const cfg = this.getConnectionConfig();
    if (this.states.size === 0 && cfg.baseUrl && cfg.accessToken) {
      try {
        await this.getStatesSnapshot();
      } catch {
        // return empty gracefully when HA is unreachable
      }
    }

    const q = (opts?.q ?? '').trim().toLowerCase();
    const domainFilter = (opts?.domain ?? '').trim().toLowerCase();
    const allowedDomains = domainFilter
      ? new Set(domainFilter.split(',').map((s) => s.trim()).filter(Boolean))
      : null;
    const limit = Math.max(1, Math.min(200, Math.round(opts?.limit ?? 50)));

    const list: HaEntitySummaryDto[] = [];
    for (const s of this.states.values()) {
      const summary = haStateToSummary(s);
      if (allowedDomains && !allowedDomains.has(summary.domain.toLowerCase())) continue;
      if (q) {
        const hayId = summary.entityId.toLowerCase();
        const hayName = summary.friendlyName.toLowerCase();
        if (!hayId.includes(q) && !hayName.includes(q)) continue;
      }
      list.push(summary);
    }

    list.sort((a, b) => {
      if (q) {
        const aPref = a.entityId.toLowerCase().startsWith(q) || a.friendlyName.toLowerCase().startsWith(q) ? 0 : 1;
        const bPref = b.entityId.toLowerCase().startsWith(q) || b.friendlyName.toLowerCase().startsWith(q) ? 0 : 1;
        if (aPref !== bPref) return aPref - bPref;
      }
      return a.entityId.localeCompare(b.entityId);
    });

    return {
      connected: this.connected,
      entities: list.slice(0, limit),
    };
  }

  getCachedEntitySummary(entityId: string): HaEntitySummaryDto | null {
    const trimmed = entityId.trim();
    if (!trimmed) return null;
    const state = this.states.get(trimmed);
    return state ? haStateToSummary(state) : null;
  }

  async getTodoItems(opts: {
    entityId: string;
    signal?: AbortSignal;
  }): Promise<{ items: HaTodoItem[]; friendlyName?: string }> {
    const cfg = this.getConnectionConfig();
    const items = await fetchHaTodoItems(cfg.baseUrl, cfg.accessToken, opts.entityId, {
      signal: opts.signal,
      fetchImpl: this.fetchImpl,
    });
    const summary = this.getCachedEntitySummary(opts.entityId);
    return {
      items,
      ...(summary?.friendlyName ? { friendlyName: summary.friendlyName } : {}),
    };
  }

  // ── HA Auto-Trigger Rules ─────────────────────────────────────────────

  reloadRules(): void {
    const triggers = this.db.listTriggerRows();
    const aliveIds = new Set(triggers.map((t) => t.id));
    for (const [id, tracker] of this.ruleTrackers.entries()) {
      if (!aliveIds.has(id)) {
        if (tracker.pendingActivateTimer) clearTimeout(tracker.pendingActivateTimer);
        if (tracker.pendingClearTimer) clearTimeout(tracker.pendingClearTimer);
        this.ruleTrackers.delete(id);
      }
    }
    this.evaluateAllHaTriggers();
  }

  private onEntityStateChanged(entityId: string): void {
    this.evaluateAllHaTriggers(entityId);
    this.notifyLiveWatchers(entityId);
  }

  private evaluateAllHaTriggers(changedEntityId?: string): void {
    if (this.states.size === 0) return;
    const triggers = this.db.listTriggerRows();
    for (const row of triggers) {
      const rule = this.db.parseTriggerHaRule(row.ha_rule_json);
      if (!rule || !rule.enabled || rule.conditions.length === 0) {
        const existing = this.ruleTrackers.get(row.id);
        if (existing) {
          if (existing.pendingActivateTimer) clearTimeout(existing.pendingActivateTimer);
          if (existing.pendingClearTimer) clearTimeout(existing.pendingClearTimer);
          this.ruleTrackers.delete(row.id);
        }
        continue;
      }

      if (changedEntityId && !rule.conditions.some((c) => c.entityId.trim() === changedEntityId)) {
        continue;
      }

      this.evaluateSingleTriggerRule(row.id, row.active !== 0, rule);
    }
  }

  private evaluateSingleTriggerRule(triggerId: string, isActive: boolean, rule: TriggerHaRule): void {
    const ruleKey = JSON.stringify(rule);
    let tracker = this.ruleTrackers.get(triggerId);
    if (!tracker) {
      tracker = {
        ruleKey,
        lastMatched: null,
        pendingActivateTimer: null,
        pendingClearTimer: null,
      };
      this.ruleTrackers.set(triggerId, tracker);
    } else if (tracker.ruleKey !== ruleKey) {
      if (tracker.pendingActivateTimer) {
        clearTimeout(tracker.pendingActivateTimer);
        tracker.pendingActivateTimer = null;
      }
      if (tracker.pendingClearTimer) {
        clearTimeout(tracker.pendingClearTimer);
        tracker.pendingClearTimer = null;
      }
      tracker.ruleKey = ruleKey;
    }

    const evalRes = evaluateHaRule(rule, (id) => this.states.get(id));
    tracker.lastMatched = evalRes.matched;

    if (evalRes.matched) {
      if (tracker.pendingClearTimer) {
        clearTimeout(tracker.pendingClearTimer);
        tracker.pendingClearTimer = null;
      }
      if (isActive) return;

      const forSec = Math.max(0, Math.round(rule.forSeconds ?? 0));
      if (forSec > 0) {
        if (tracker.pendingActivateTimer) return;
        tracker.pendingActivateTimer = setTimeout(() => {
          tracker!.pendingActivateTimer = null;
          if (this.stopped) return;
          const latestRow = this.db.getTriggerRow(triggerId);
          if (!latestRow || latestRow.active !== 0) return;
          const latestRule = this.db.parseTriggerHaRule(latestRow.ha_rule_json);
          if (!latestRule?.enabled) return;
          const recheck = evaluateHaRule(latestRule, (id) => this.states.get(id));
          if (recheck.matched) {
            void this.runner.activateTrigger(triggerId, {
              source: 'ha',
              reason: recheck.reason,
            });
          }
        }, forSec * 1000);
        tracker.pendingActivateTimer.unref?.();
      } else {
        void this.runner.activateTrigger(triggerId, {
          source: 'ha',
          reason: evalRes.reason,
        });
      }
    } else {
      if (tracker.pendingActivateTimer) {
        clearTimeout(tracker.pendingActivateTimer);
        tracker.pendingActivateTimer = null;
      }
      if (!isActive) return;

      const clearForSec = Math.max(0, Math.round(rule.clearForSeconds ?? 0));
      if (clearForSec > 0) {
        if (tracker.pendingClearTimer) return;
        tracker.pendingClearTimer = setTimeout(() => {
          tracker!.pendingClearTimer = null;
          if (this.stopped) return;
          const latestRow = this.db.getTriggerRow(triggerId);
          if (!latestRow || latestRow.active === 0) return;
          const latestRule = this.db.parseTriggerHaRule(latestRow.ha_rule_json);
          if (!latestRule?.enabled) return;
          const recheck = evaluateHaRule(latestRule, (id) => this.states.get(id));
          if (!recheck.matched) {
            void this.runner.clearTrigger(triggerId, {
              trigger: 'ha_rule_cleared',
            });
          }
        }, clearForSec * 1000);
        tracker.pendingClearTimer.unref?.();
      } else {
        void this.runner.clearTrigger(triggerId, {
          trigger: 'ha_rule_cleared',
        });
      }
    }
  }

  // ── Debounced Live Auto-Push Coordinator ──────────────────────────────

  rebuildLiveWatchIndex(): void {
    this.liveWatchByMac.clear();
    const cfg = this.getConnectionConfig();
    const fallbackCooldownSec = cfg.defaultLiveCooldownSec || 60;
    const nowMs = this.nowFn();
    const layouts = new Map(this.db.listLayoutRows().map((l) => [l.id, l]));
    const activeMacs = new Set<string>();

    for (const binding of this.db.listBindingRows()) {
      const layered = this.runner.resolveTagEffective(binding.mac, nowMs);
      const eff = layered.effective;
      if (!eff.layoutId) continue;
      const layout = layouts.get(eff.layoutId);
      if (!layout) continue;

      let tree;
      try {
        tree = normalizeLayoutNode(JSON.parse(layout.tree_json));
      } catch {
        continue;
      }

      const tasksGlobal = this.db.getPluginSettings(TASKS_PLUGIN_ID) ?? {};
      const globalTasksProvider =
        typeof tasksGlobal.provider === 'string' && tasksGlobal.provider.trim()
          ? tasksGlobal.provider.trim()
          : 'ha-todo';
      const globalTasksHaEntity =
        typeof tasksGlobal.haEntityId === 'string' ? tasksGlobal.haEntityId.trim() : '';

      const rulesByEntity = new Map<string, HaLiveWatchRule[]>();
      const todoEntityIds = new Set<string>();

      for (const tile of collectTileNodes(tree)) {
        if (tile.pluginId === HA_PLUGIN_ID) {
          if (!eff.livePushEnabled && tile.config?.livePush !== true) continue;
          const tileRules = extractHaLiveWatchRulesFromTile(tile.tileType, tile.config);
          for (const rule of tileRules) {
            const list = rulesByEntity.get(rule.entityId) ?? [];
            list.push(rule);
            rulesByEntity.set(rule.entityId, list);
          }
          continue;
        }
        if (tile.pluginId === TASKS_PLUGIN_ID) {
          const tileProvider =
            typeof tile.config?.provider === 'string' && tile.config.provider.trim()
              ? tile.config.provider.trim()
              : globalTasksProvider;
          if (tileProvider !== 'ha-todo') continue;
          const tileEntity =
            typeof tile.config?.haEntityId === 'string' && tile.config.haEntityId.trim()
              ? tile.config.haEntityId.trim()
              : globalTasksHaEntity;
          if (!tileEntity || !tileEntity.startsWith('todo.')) continue;
          if (eff.livePushEnabled || tile.config?.livePush === true) {
            todoEntityIds.add(tileEntity);
          }
        }
      }

      if (rulesByEntity.size > 0 || todoEntityIds.size > 0) {
        activeMacs.add(binding.mac);
        this.liveWatchByMac.set(binding.mac, {
          mac: binding.mac,
          rulesByEntity,
          todoEntityIds,
          cooldownMs: Math.max(5, eff.livePushCooldownSec || fallbackCooldownSec) * 1000,
        });

        // Seed initial displayed baselines for newly watched entities from current cached HA states
        // (while preserving any existing baselines for entities already being tracked on this tag).
        let baseline = this.displayedBaselineByMac.get(binding.mac);
        if (!baseline) {
          baseline = new Map<string, string>();
          this.displayedBaselineByMac.set(binding.mac, baseline);
        }
        const watchedIds = new Set<string>([...rulesByEntity.keys(), ...todoEntityIds]);
        for (const existingId of [...baseline.keys()]) {
          if (!watchedIds.has(existingId)) baseline.delete(existingId);
        }
        for (const eid of watchedIds) {
          if (!baseline.has(eid)) {
            const st = this.states.get(eid);
            if (st !== undefined) {
              baseline.set(eid, st.state);
            }
          }
        }
      }
    }

    for (const mac of [...this.displayedBaselineByMac.keys()]) {
      if (!activeMacs.has(mac)) this.displayedBaselineByMac.delete(mac);
    }
  }

  /**
   * Records the current HA entity states as the newly displayed baseline for `mac`
   * (called whenever a layout push succeeds via schedule, manual push, or live push).
   */
  recordDisplayedStatesForTag(mac: string): void {
    const watch = this.liveWatchByMac.get(mac);
    if (!watch) return;
    let baseline = this.displayedBaselineByMac.get(mac);
    if (!baseline) {
      baseline = new Map<string, string>();
      this.displayedBaselineByMac.set(mac, baseline);
    }
    for (const eid of watch.rulesByEntity.keys()) {
      const st = this.states.get(eid);
      if (st !== undefined) baseline.set(eid, st.state);
    }
    for (const eid of watch.todoEntityIds) {
      const st = this.states.get(eid);
      if (st !== undefined) baseline.set(eid, st.state);
    }
  }

  private hasQualifyingLiveChange(watch: LiveWatchEntry, entityId: string): boolean {
    const baseline = this.displayedBaselineByMac.get(watch.mac);
    const prevState = baseline?.get(entityId);
    const nextState = this.states.get(entityId)?.state;

    if (watch.todoEntityIds.has(entityId)) {
      if (prevState === undefined || prevState !== nextState) return true;
    }

    const rules = watch.rulesByEntity.get(entityId);
    if (!rules || rules.length === 0) return false;
    return rules.some((rule) => shouldTriggerHaLivePush(rule, prevState, nextState));
  }

  private hasAnyQualifyingLiveChange(watch: LiveWatchEntry): boolean {
    for (const eid of watch.rulesByEntity.keys()) {
      if (this.hasQualifyingLiveChange(watch, eid)) return true;
    }
    for (const eid of watch.todoEntityIds) {
      if (this.hasQualifyingLiveChange(watch, eid)) return true;
    }
    return false;
  }

  private notifyLiveWatchers(entityId: string): void {
    const nowMs = this.nowFn();
    for (const watch of this.liveWatchByMac.values()) {
      if (!watch.rulesByEntity.has(entityId) && !watch.todoEntityIds.has(entityId)) continue;
      if (!this.hasQualifyingLiveChange(watch, entityId)) continue;
      if (this.livePushTimers.has(watch.mac)) continue;

      const lastMs = this.livePushLastMs.get(watch.mac) ?? 0;
      const elapsed = nowMs - lastMs;
      const waitMs = elapsed >= watch.cooldownMs ? this.coalesceMs : Math.max(this.coalesceMs, watch.cooldownMs - elapsed);

      const timer = setTimeout(() => {
        this.livePushTimers.delete(watch.mac);
        if (this.stopped) return;
        const latestWatch = this.liveWatchByMac.get(watch.mac);
        if (!latestWatch || !this.hasAnyQualifyingLiveChange(latestWatch)) return;
        this.livePushLastMs.set(watch.mac, this.nowFn());
        this.fetchCache.invalidatePlugin(HA_PLUGIN_ID);
        this.fetchCache.invalidatePlugin(TASKS_PLUGIN_ID);
        void this.runner.runTagEffective(watch.mac, 'ha_live', false).then((res) => {
          if (res.status === 'ok' || res.status === 'unchanged') {
            this.recordDisplayedStatesForTag(watch.mac);
          }
        });
      }, waitMs);
      timer.unref?.();
      this.livePushTimers.set(watch.mac, timer);
    }
  }
}
