import type { ApStatusDto, ApTestResultDto } from '../../shared/types.js';
import { normalizeApUrl, normalizeMac, type AccessPointRow, type HubDatabase } from '../db.js';
import { formatErrorMessage } from '../utils/errors.js';
import { OeplApClient, type ApStatsResponse, type ApSyncedTag, type UploadRawOptions } from './client.js';

export interface OeplApManagerOptions {
  singleClientOverride?: OeplApClient;
  clientFactory?: (ap: AccessPointRow) => OeplApClient;
  nowFn?: () => number;
}

interface CachedStatus {
  online: boolean;
  alias?: string;
  hw?: string;
  channel?: number;
  tags?: number;
  pending?: number;
  epoch?: number;
  psramFreeKb?: number;
  spiffsFreeKb?: number;
  lastSyncAt: string | null;
  error?: string;
}

export class OeplApManager {
  private readonly singleClientOverride?: OeplApClient;
  private readonly clientFactory?: (ap: AccessPointRow) => OeplApClient;
  private readonly nowFn: () => number;
  private readonly clientCache = new Map<string, { baseUrl: string; client: OeplApClient }>();
  private readonly statusCache = new Map<string, CachedStatus>();
  private syncAllInFlight: Promise<ApStatusDto[]> | null = null;
  private lastSyncAllCompletedMs = 0;
  private readonly syncSingleInFlight = new Map<string, Promise<ApStatusDto>>();

  constructor(
    private readonly db: HubDatabase,
    opts?: OeplApManagerOptions
  ) {
    this.singleClientOverride = opts?.singleClientOverride;
    this.clientFactory = opts?.clientFactory;
    this.nowFn = opts?.nowFn ?? (() => Date.now());
  }

  getClientForAp(ap: AccessPointRow): OeplApClient {
    if (this.singleClientOverride) {
      return this.singleClientOverride;
    }
    const existing = this.clientCache.get(ap.id);
    if (existing && existing.baseUrl === ap.base_url) {
      return existing.client;
    }
    const client = this.clientFactory
      ? this.clientFactory(ap)
      : new OeplApClient(() => this.db.getAccessPoint(ap.id)?.base_url ?? ap.base_url);
    this.clientCache.set(ap.id, { baseUrl: ap.base_url, client });
    return client;
  }

  invalidateClient(apId: string, clearStatus = false): void {
    this.clientCache.delete(apId);
    this.lastSyncAllCompletedMs = 0;
    if (clearStatus) {
      this.statusCache.delete(apId);
    }
  }

  async testConnection(rawBaseUrl: string): Promise<ApTestResultDto> {
    try {
      const cleanUrl = normalizeApUrl(rawBaseUrl);
      const client = new OeplApClient(() => cleanUrl);
      const stats = await client.fetchApStats();
      return {
        ok: true,
        stats: {
          alias: stats.alias,
          hw: stats.hw,
          online: Boolean(stats.online),
          channel: Number(stats.channel ?? 0),
          tags: Number(stats.tags ?? 0),
          pending: Number(stats.pending ?? 0),
          epoch: stats.epoch,
        },
      };
    } catch (err) {
      return {
        ok: false,
        error: formatErrorMessage(err),
      };
    }
  }

  private async pollApRaw(ap: AccessPointRow): Promise<{
    ap: AccessPointRow;
    ok: boolean;
    stats?: ApStatsResponse;
    tags?: ApSyncedTag[];
    syncedAtMs: number;
    error?: string;
  }> {
    const syncedAtMs = this.nowFn();
    try {
      const client = this.getClientForAp(ap);
      const stats = await client.fetchApStats();
      const tags = await client.fetchAllTags();
      return { ap, ok: true, stats, tags, syncedAtMs };
    } catch (err) {
      return {
        ap,
        ok: false,
        syncedAtMs,
        error: formatErrorMessage(err),
      };
    }
  }

  private applyPollResult(res: {
    ap: AccessPointRow;
    ok: boolean;
    stats?: ApStatsResponse;
    tags?: ApSyncedTag[];
    syncedAtMs: number;
    error?: string;
  }): void {
    const syncedAtIso = new Date(res.syncedAtMs).toISOString();
    if (res.ok && res.stats && res.tags) {
      const apEpoch =
        res.stats.epoch !== undefined && Number.isFinite(Number(res.stats.epoch)) && Number(res.stats.epoch) > 0
          ? Math.floor(Number(res.stats.epoch))
          : Math.floor(res.syncedAtMs / 1000);
      this.db.replaceApTagObservations(res.ap.id, res.tags, {
        apEpoch,
        syncedAtMs: res.syncedAtMs,
        pruneMissing: true,
      });
      this.statusCache.set(res.ap.id, {
        online: Boolean(res.stats.online),
        alias: res.stats.alias,
        hw: res.stats.hw,
        channel: res.stats.channel,
        tags: res.tags.length,
        pending: res.stats.pending,
        epoch: res.stats.epoch,
        psramFreeKb: res.stats.psram_free_kb,
        spiffsFreeKb: res.stats.spiffs_free_kb,
        lastSyncAt: syncedAtIso,
        error: undefined,
      });
    } else {
      const prev = this.statusCache.get(res.ap.id);
      this.statusCache.set(res.ap.id, {
        ...(prev ?? {}),
        online: false,
        lastSyncAt: prev?.lastSyncAt ?? null,
        error: res.error || 'Sync failed',
      });
    }
  }

  async syncSingleAp(apId: string): Promise<ApStatusDto> {
    const ap = this.db.getAccessPoint(apId);
    if (!ap) {
      throw new Error(`Access Point not found: ${apId}`);
    }
    const existing = this.syncSingleInFlight.get(apId);
    if (existing) {
      return existing;
    }
    const run = (async () => {
      if (ap.enabled !== 0) {
        const res = await this.pollApRaw(ap);
        this.applyPollResult(res);
        this.db.recomputeEffectiveTags({
          onlineApIds: this.getOnlineApIdSet(),
          nowMs: this.nowFn(),
          pruneOrphanedUnbound: true,
        });
      }
      return this.getApStatus(apId)!;
    })();
    this.syncSingleInFlight.set(apId, run);
    try {
      return await run;
    } finally {
      if (this.syncSingleInFlight.get(apId) === run) {
        this.syncSingleInFlight.delete(apId);
      }
    }
  }

  async syncAllAps(opts?: { maxAgeMs?: number }): Promise<ApStatusDto[]> {
    const maxAgeMs = opts?.maxAgeMs ?? 0;
    if (
      maxAgeMs > 0 &&
      this.lastSyncAllCompletedMs > 0 &&
      this.nowFn() - this.lastSyncAllCompletedMs < maxAgeMs
    ) {
      return this.getApStatuses();
    }

    if (this.syncAllInFlight) {
      return this.syncAllInFlight;
    }

    const run = (async () => {
      const aps = this.db.listAccessPoints().filter((ap) => ap.enabled !== 0);
      if (aps.length === 0) {
        this.db.recomputeEffectiveTags({
          onlineApIds: new Set<string>(),
          nowMs: this.nowFn(),
          pruneOrphanedUnbound: true,
        });
        this.lastSyncAllCompletedMs = this.nowFn();
        return this.getApStatuses();
      }

      const settled = await Promise.allSettled(aps.map((ap) => this.pollApRaw(ap)));
      for (let i = 0; i < settled.length; i++) {
        const item = settled[i];
        if (item.status === 'fulfilled') {
          this.applyPollResult(item.value);
        } else {
          this.applyPollResult({
            ap: aps[i],
            ok: false,
            syncedAtMs: this.nowFn(),
            error: formatErrorMessage(item.reason),
          });
        }
      }

      this.db.recomputeEffectiveTags({
        onlineApIds: this.getOnlineApIdSet(),
        nowMs: this.nowFn(),
        pruneOrphanedUnbound: true,
      });
      this.lastSyncAllCompletedMs = this.nowFn();
      return this.getApStatuses();
    })();

    this.syncAllInFlight = run;
    try {
      return await run;
    } finally {
      if (this.syncAllInFlight === run) {
        this.syncAllInFlight = null;
      }
    }
  }

  getOnlineApIdSet(): Set<string> {
    const online = new Set<string>();
    for (const ap of this.db.listAccessPoints()) {
      if (ap.enabled === 0) continue;
      if (this.statusCache.get(ap.id)?.online) {
        online.add(ap.id);
      }
    }
    return online;
  }

  private buildStatusDto(
    ap: AccessPointRow,
    observedCounts: Map<string, number>,
    activeCounts: Map<string, number>
  ): ApStatusDto {
    const cached = this.statusCache.get(ap.id);
    const enabled = ap.enabled !== 0;
    return {
      id: ap.id,
      name: ap.name,
      enabled,
      sortOrder: ap.sort_order,
      online: enabled ? Boolean(cached?.online) : false,
      alias: cached?.alias || ap.name,
      hw: cached?.hw || (enabled ? 'Not synced yet' : 'Disabled'),
      channel: cached?.channel ?? 0,
      tags: cached?.tags ?? observedCounts.get(ap.id) ?? 0,
      activeTags: activeCounts.get(ap.id) ?? 0,
      pending: cached?.pending ?? 0,
      epoch: cached?.epoch,
      psramFreeKb: cached?.psramFreeKb,
      spiffsFreeKb: cached?.spiffsFreeKb,
      apUrl: ap.base_url,
      apUiUrl: ap.ui_url || ap.base_url,
      lastSyncAt: cached?.lastSyncAt ?? null,
      error: enabled ? cached?.error : undefined,
    };
  }

  getApStatus(apId: string): ApStatusDto | undefined {
    const ap = this.db.getAccessPoint(apId);
    if (!ap) return undefined;
    return this.buildStatusDto(ap, this.db.countObservedTagsByAp(), this.db.countActiveTagsByAp());
  }

  getApStatuses(): ApStatusDto[] {
    const observedCounts = this.db.countObservedTagsByAp();
    const activeCounts = this.db.countActiveTagsByAp();
    return this.db.listAccessPoints().map((ap) => this.buildStatusDto(ap, observedCounts, activeCounts));
  }

  getAggregateApStatus(): ApStatusDto {
    const statuses = this.getApStatuses();
    const enabled = statuses.filter((a) => a.enabled);
    const totalTagCount = this.db.listTagCache().length;
    if (enabled.length === 0) {
      const first = statuses[0];
      return {
        id: first?.id ?? 'default',
        name: first?.name ?? 'OEPL AP',
        enabled: false,
        sortOrder: 0,
        online: false,
        alias: statuses.length === 0 ? 'No AP Configured' : 'APs Disabled',
        hw: statuses.length === 0 ? 'No AP Configured' : 'All APs disabled',
        channel: 0,
        tags: totalTagCount,
        activeTags: 0,
        pending: 0,
        apUrl: first?.apUrl ?? '',
        apUiUrl: first?.apUiUrl ?? '',
        lastSyncAt: first?.lastSyncAt ?? null,
        error: first?.error,
      };
    }

    if (enabled.length === 1) {
      const only = enabled[0];
      return {
        ...only,
        tags: totalTagCount,
      };
    }

    const onlineList = enabled.filter((a) => a.online);
    const primary = onlineList[0] ?? enabled[0];
    const latestSync = enabled
      .map((a) => a.lastSyncAt)
      .filter((s): s is string => Boolean(s))
      .sort()
      .pop() ?? null;
    const errors = enabled
      .filter((a) => a.error)
      .map((a) => `${a.name}: ${a.error}`);

    return {
      id: primary.id,
      name: `${onlineList.length}/${enabled.length} APs`,
      enabled: true,
      sortOrder: primary.sortOrder,
      online: onlineList.length > 0,
      alias: `${onlineList.length}/${enabled.length} APs`,
      hw: enabled.map((a) => `${a.name} (${a.online ? `Ch ${a.channel}` : 'offline'})`).join(' · '),
      channel: primary.channel,
      tags: totalTagCount,
      activeTags: enabled.reduce((s, a) => s + a.activeTags, 0),
      pending: enabled.reduce((s, a) => s + a.pending, 0),
      apUrl: primary.apUrl,
      apUiUrl: primary.apUiUrl,
      lastSyncAt: latestSync,
      error: errors.length > 0 ? errors.join('; ') : undefined,
    };
  }

  resolveApForTag(rawMac: string): { ap: AccessPointRow; routeMode: 'pinned' | 'auto'; client: OeplApClient } {
    const mac = normalizeMac(rawMac);
    const binding = this.db.getBindingRow(mac);

    if (binding?.pinned_ap_id) {
      const pinned = this.db.getAccessPoint(binding.pinned_ap_id);
      if (!pinned) {
        throw new Error(`Pinned Access Point "${binding.pinned_ap_id}" no longer exists for tag ${mac}`);
      }
      if (pinned.enabled === 0) {
        throw new Error(`Pinned Access Point "${pinned.name}" is disabled for tag ${mac}`);
      }
      return { ap: pinned, routeMode: 'pinned', client: this.getClientForAp(pinned) };
    }

    let tag = this.db.getTagCache(mac);
    if (!tag?.active_ap_id) {
      this.db.recomputeEffectiveTags({
        macs: [mac],
        onlineApIds: this.getOnlineApIdSet(),
        nowMs: Date.now(),
      });
      tag = this.db.getTagCache(mac);
    }

    if (tag?.active_ap_id) {
      const activeAp = this.db.getAccessPoint(tag.active_ap_id);
      if (activeAp && activeAp.enabled !== 0) {
        return { ap: activeAp, routeMode: 'auto', client: this.getClientForAp(activeAp) };
      }
    }

    throw new Error(`No enabled OEPL AP has seen tag ${mac}`);
  }

  async uploadRawToTag(
    rawMac: string,
    payload: Uint8Array,
    opts: UploadRawOptions
  ): Promise<{ apId: string; apName: string; responseText: string }> {
    const { ap, client } = this.resolveApForTag(rawMac);
    const responseText = await client.uploadRaw(rawMac, payload, opts);
    return { apId: ap.id, apName: ap.name, responseText };
  }

  async setTagPullInterval(
    rawMac: string,
    pullIntervalSec: number,
    apId?: string
  ): Promise<{ apId: string; apName: string; pullIntervalSec: number }> {
    const mac = normalizeMac(rawMac);
    const normalized =
      pullIntervalSec <= 0
        ? 0
        : Math.max(5, Math.min(86400, Math.round(pullIntervalSec)));

    let ap: AccessPointRow | undefined;
    let client: OeplApClient;
    if (apId) {
      ap = this.db.getAccessPoint(apId);
      if (!ap || ap.enabled === 0) {
        throw new Error(`Access Point "${apId}" unavailable for tag ${mac}`);
      }
      client = this.getClientForAp(ap);
    } else {
      const resolved = this.resolveApForTag(mac);
      ap = resolved.ap;
      client = resolved.client;
    }

    await client.saveTagConfig(mac, { pullIntervalSec: normalized });
    this.db.updateTagCachePullInterval(mac, normalized);
    return { apId: ap.id, apName: ap.name, pullIntervalSec: normalized };
  }
}
