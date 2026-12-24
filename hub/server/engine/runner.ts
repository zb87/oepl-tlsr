import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  collectTileNodes,
  normalizeLayoutCanvas,
  normalizeLayoutNode,
  normalizeLayoutStyle,
} from '../../shared/layoutTree.js';
import type {
  ApStatusDto,
  ColorOverride,
  DisplayPushMode,
  DitherMode,
  LayoutCanvasSpec,
  LayoutDisplayedContentDto,
  LayoutDto,
  LayoutNode,
  LayoutPreviewRequest,
  LayoutPreviewResponse,
  LayoutStyle,
  Rotation,
  RunDisplayDetailDto,
  TagActiveTriggerSummary,
  TagApObservationDto,
  TagEffectiveConfigDto,
  TagWithBindingDto,
  TileRenderStatusDto,
  TriggerDto,
  TriggerSource,
} from '../../shared/types.js';
import { DEFAULT_TIMEZONE } from '../config.js';
import {
  computeBindingSettingsHash,
  normalizeCheckinIntervalSec,
  normalizeColorMode,
  normalizeDither,
  normalizeLut,
  normalizeMac,
  normalizeRotation,
  normalizeSelectiveFullInterval,
  normalizeSelectiveMode,
  type ApTagObservationRow,
  type BindingRow,
  type HubDatabase,
  type LayoutRow,
  type TagCacheRow,
  type TileCacheEntry,
} from '../db.js';
import type { OeplApClient } from '../oepl/client.js';
import {
  OEPL_CAP_SUPPORTS_SELECTIVE,
  encodeSelectiveG5,
} from '../oepl/g5.js';
import { OeplApManager } from '../oepl/manager.js';
import { decodePngToRgba } from '../oepl/png.js';
import { quantizeAndEncode } from '../oepl/quantizer.js';
import { PREDEFINED_IMAGE_PLUGIN_ID } from '../plugins/predefined-image/index.js';
import { PluginRegistry } from '../plugins/registry.js';
import {
  applyTileConfigDefaults,
  resolveEffectiveDataConfig,
  type PluginContext,
  type PluginFetchResult,
} from '../plugins/sdk.js';
import type { ImageStore } from '../storage/imageStore.js';
import { UploadStore } from '../storage/uploadStore.js';
import { PluginFetchCache, computeDataConfigHash } from './fetchCache.js';
import { resolveMockScenarioData } from './liveCaptureStore.js';
import {
  renderLayoutToDisplayPayload,
  type DisplayHardwareSpec,
  type DisplayRenderOptions,
  type PipelineRenderOutput,
  type ResolvedTileRenderInput,
} from './pipeline.js';
import { formatErrorMessage } from '../utils/errors.js';
import {
  isTriggerExpired,
  resolveEffectiveTagConfig,
  type ResolvedLayeredConfig,
} from './layeredConfig.js';
import { getNextRunsForSchedule } from './scheduler.js';

export interface ActivateTriggerOptions {
  source?: TriggerSource;
  reason?: string | null;
  maxActiveSec?: number | null;
  force?: boolean;
}

export interface TriggerRunResult {
  status: 'ok' | 'unchanged' | 'partial' | 'error';
  summary: string | null;
  details: RunDisplayDetailDto[];
}

export interface ResolvedLayoutFetch {
  tileInputs: Map<string, ResolvedTileRenderInput>;
  tileStatuses: Record<string, TileRenderStatusDto>;
  nextTileCache: Record<string, TileCacheEntry>;
  contentHash: string;
  summary: string;
  warnings: string[];
  hasAnyErrorOrFallback: boolean;
  allConfiguredFailedWithoutCache: boolean;
}

function tagRowToHw(t: TagCacheRow): DisplayHardwareSpec {
  return {
    width: t.width,
    height: t.height,
    bufRot: t.buf_rot,
    bpp: t.bpp,
    hwColor: t.hw_color,
    capabilities: t.capabilities,
    apLut: t.ap_lut,
  };
}

function parseLayoutTreeAndStyle(row: LayoutRow): { tree: LayoutNode; style: LayoutStyle } {
  const rawStyle = JSON.parse(row.style_json || '{}') as Record<string, unknown>;
  const legacyGap = typeof rawStyle.gap === 'number' ? rawStyle.gap : 4;
  return {
    style: normalizeLayoutStyle(rawStyle as Partial<LayoutStyle>),
    tree: normalizeLayoutNode(JSON.parse(row.tree_json), new Set(), legacyGap),
  };
}

export class HubRunner {
  public readonly apManager: OeplApManager;
  public readonly fetchCache: PluginFetchCache;
  private readonly livePreviewCache = new Map<string, { key: string; png: Uint8Array }>();
  private readonly mockPreviewInFlight = new Map<
    string,
    Promise<{ preview: LayoutDisplayedContentDto | null; generated: boolean }>
  >();
  private triggerQueue: Promise<void> = Promise.resolve();
  private tickRunning = false;
  private onScheduleChange?: () => void;
  private onTriggersStateChange?: () => void;
  private onTagPushed?: (mac: string) => void;
  private haSnapshotProvider?: PluginContext['getHaStates'];
  private haTodoProvider?: PluginContext['getHaTodoItems'];

  constructor(
    private readonly db: HubDatabase,
    private readonly registry: PluginRegistry,
    apClientOrManager: OeplApManager | OeplApClient,
    private readonly imageStore: ImageStore,
    private readonly uploadStore: UploadStore = new UploadStore(db.dataDir),
    fetchCache?: PluginFetchCache
  ) {
    this.apManager =
      apClientOrManager instanceof OeplApManager
        ? apClientOrManager
        : new OeplApManager(db, { singleClientOverride: apClientOrManager });
    this.fetchCache = fetchCache ?? new PluginFetchCache(15_000);
  }

  setOnScheduleChange(cb: () => void): void {
    this.onScheduleChange = cb;
  }

  setOnTriggersStateChange(cb: () => void): void {
    this.onTriggersStateChange = cb;
  }

  setOnTagPushed(cb: (mac: string) => void): void {
    this.onTagPushed = cb;
  }

  setHaSnapshotProvider(fn: PluginContext['getHaStates']): void {
    this.haSnapshotProvider = fn;
  }

  setHaTodoProvider(fn: PluginContext['getHaTodoItems']): void {
    this.haTodoProvider = fn;
  }

  private getTargetApIdForTag(tag: TagCacheRow, binding?: BindingRow): string | null {
    return binding?.pinned_ap_id ?? tag.active_ap_id ?? null;
  }

  private withTriggerLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.triggerQueue.then(fn, fn);
    this.triggerQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private resolveLayoutDisplayOptions(
    layout: LayoutRow,
    optsSource: {
      colorMode: ColorOverride;
      rotate: Rotation;
      lut: number;
      dither: DitherMode;
      invert: boolean;
    }
  ): { opts: DisplayRenderOptions; overridden: boolean; layoutColorMode: 'bw' | 'bwr' } {
    let layoutColorMode: 'bw' | 'bwr' = 'bwr';
    try {
      const canvas = normalizeLayoutCanvas(JSON.parse(layout.canvas_json));
      layoutColorMode = canvas.colorMode === 'bw' ? 'bw' : 'bwr';
    } catch {
      layoutColorMode = 'bwr';
    }

    return {
      opts: {
        colorMode: normalizeColorMode(optsSource.colorMode),
        rotate: normalizeRotation(optsSource.rotate, 0),
        lut: normalizeLut(optsSource.lut, 1),
        dither: normalizeDither(optsSource.dither, 0),
        invert: Boolean(optsSource.invert),
      },
      overridden: false,
      layoutColorMode,
    };
  }

  async applyTagCheckinInterval(rawMac: string, intervalSec: number): Promise<void> {
    if (!Number.isFinite(intervalSec) || intervalSec < 0) return;
    const mac = normalizeMac(rawMac);
    try {
      await this.apManager.setTagPullInterval(mac, normalizeCheckinIntervalSec(intervalSec, 0));
    } catch (err) {
      const msg = formatErrorMessage(err);
      console.warn(`[epaper-hub] Failed to set check-in interval (${intervalSec}s) on ${mac}: ${msg}`);
    }
  }

  cleanupUnreferencedUpload(imageId: string | null | undefined): boolean {
    const clean = typeof imageId === 'string' ? imageId.trim().toLowerCase() : '';
    if (!clean) return false;
    const trees: string[] = [
      ...this.db.listLayoutRows().map((r) => r.tree_json),
      ...this.db.listAllLayoutVersionTrees(),
    ];
    for (const treeJson of trees) {
      try {
        const tree = normalizeLayoutNode(JSON.parse(treeJson));
        for (const tile of collectTileNodes(tree)) {
          if (tile.pluginId !== PREDEFINED_IMAGE_PLUGIN_ID) continue;
          const ref = typeof tile.config?.imageId === 'string' ? tile.config.imageId.trim().toLowerCase() : '';
          if (ref === clean) {
            return false;
          }
        }
      } catch {
        // Ignore malformed tree_json
      }
    }
    return this.uploadStore.deleteImage(clean);
  }

  collectImageIdsFromTree(tree: LayoutNode): string[] {
    const out: string[] = [];
    for (const tile of collectTileNodes(tree)) {
      if (tile.pluginId === PREDEFINED_IMAGE_PLUGIN_ID && typeof tile.config?.imageId === 'string') {
        const id = tile.config.imageId.trim().toLowerCase();
        if (id) out.push(id);
      }
    }
    return out;
  }

  private async resolveLayoutTileData(
    tree: LayoutNode,
    style: LayoutStyle,
    existingCache: Record<string, TileCacheEntry>,
    opts: {
      now: Date;
      timezone: string;
      isTrigger?: boolean;
      useMock?: boolean;
      scenarioMap?: Record<string, string>;
      bypassCache?: boolean;
    }
  ): Promise<ResolvedLayoutFetch> {
    const tileNodes = collectTileNodes(tree);
    const tileInputs = new Map<string, ResolvedTileRenderInput>();
    const tileStatuses: Record<string, TileRenderStatusDto> = {};
    const nextTileCache: Record<string, TileCacheEntry> = { ...existingCache };
    const warnings: string[] = [];
    const summaryParts: string[] = [];
    const perTileContentHashes: Record<string, string> = {};

    let configuredCount = 0;
    let uncachedFailureCount = 0;
    let fallbackCount = 0;

    // Fetch all configured tiles concurrently; system-wide PluginFetchCache dedups identical RPCs
    await Promise.all(
      tileNodes.map(async (tileNode) => {
        if (!tileNode.pluginId || !tileNode.tileType) {
          tileInputs.set(tileNode.id, { status: 'empty' });
          tileStatuses[tileNode.id] = { status: 'empty' };
          perTileContentHashes[tileNode.id] = 'empty';
          return;
        }

        const resolved = this.registry.getTile(tileNode.pluginId, tileNode.tileType);
        if (!resolved) {
          const msg = `Unknown tile: ${tileNode.pluginId}/${tileNode.tileType}`;
          configuredCount++;
          uncachedFailureCount++;
          warnings.push(msg);
          tileInputs.set(tileNode.id, { status: 'error', error: msg });
          tileStatuses[tileNode.id] = { status: 'error', error: msg };
          perTileContentHashes[tileNode.id] = `error:${msg}`;
          return;
        }

        configuredCount++;
        const { plugin, tile } = resolved;
        const globalCfg = this.db.getPluginSettings(plugin.id);
        const effectiveDataCfg = resolveEffectiveDataConfig(plugin, globalCfg, tileNode.config);
        const dataConfigHash = computeDataConfigHash(plugin.id, effectiveDataCfg);
        const mergedCfg = applyTileConfigDefaults(plugin, tile, tileNode.config, globalCfg);

        const scenarioId = opts.scenarioMap?.[tileNode.id] ?? opts.scenarioMap?.[plugin.id];
        const wantMock =
          scenarioId === 'live'
            ? undefined
            : scenarioId
              ? scenarioId
              : opts.useMock
                ? plugin.mockScenarios?.[0]?.id
                : undefined;

        let fetched: PluginFetchResult<unknown> | null = null;
        let fetchErr: string | null = null;

        try {
          if (wantMock) {
            const mockCtx: PluginContext = {
              timezone: opts.timezone,
              isTrigger: opts.isTrigger,
              dataDir: this.db.dataDir,
              getHaStates: this.haSnapshotProvider,
              getHaTodoItems: this.haTodoProvider,
            };
            fetched = await resolveMockScenarioData(
              plugin,
              wantMock,
              effectiveDataCfg,
              mockCtx,
              this.db
            );
            // When useMock is active and the requested scenario no longer exists (e.g. deleted custom mock),
            // fall back to the plugin's first built-in mock rather than unexpectedly calling live upstream APIs.
            if (!fetched && opts.useMock && plugin.mockScenarios?.[0]) {
              const fallbackRes = await plugin.mockScenarios[0].getData(effectiveDataCfg, mockCtx);
              fetched =
                typeof plugin.mergeLiveFallbackForMock === 'function'
                  ? {
                      ...fallbackRes,
                      data: await plugin.mergeLiveFallbackForMock(
                        fallbackRes.data as never,
                        effectiveDataCfg as never,
                        mockCtx
                      ),
                    }
                  : fallbackRes;
            }
          }
          if (!fetched && !opts.useMock) {
            const res = await this.fetchCache.getOrFetch(
              plugin.id,
              effectiveDataCfg,
              () =>
                plugin.fetchData(effectiveDataCfg, {
                  timezone: opts.timezone,
                  isTrigger: opts.isTrigger,
                  dataDir: this.db.dataDir,
                  getHaStates: this.haSnapshotProvider,
                  getHaTodoItems: this.haTodoProvider,
                }),
              { bypassCache: opts.bypassCache }
            );
            fetched = res.result;
          } else if (!fetched && opts.useMock && !wantMock) {
            // Explicit 'live' override in scenarioMap while opts.useMock is true (e.g. predefined-image in ensure-preview)
            const res = await this.fetchCache.getOrFetch(
              plugin.id,
              effectiveDataCfg,
              () =>
                plugin.fetchData(effectiveDataCfg, {
                  timezone: opts.timezone,
                  isTrigger: opts.isTrigger,
                  dataDir: this.db.dataDir,
                  getHaStates: this.haSnapshotProvider,
                  getHaTodoItems: this.haTodoProvider,
                }),
              { bypassCache: opts.bypassCache }
            );
            fetched = res.result;
          } else if (!fetched) {
            fetchErr = `Unknown mock scenario: ${wantMock}`;
          }
        } catch (err) {
          fetchErr = formatErrorMessage(err);
        }

        if (fetched) {
          const tileHash = tile.computeContentHash
            ? tile.computeContentHash(fetched.data, mergedCfg, { now: opts.now, timezone: opts.timezone })
            : fetched.contentHash;
          perTileContentHashes[tileNode.id] = tileHash;
          if (fetched.summary) summaryParts.push(fetched.summary);

          if (!wantMock) {
            nextTileCache[tileNode.id] = {
              dataConfigHash,
              pluginId: plugin.id,
              data: fetched.data,
              contentHash: tileHash,
              summary: fetched.summary,
              fetchedAt: opts.now.toISOString(),
            };
          }

          tileInputs.set(tileNode.id, {
            status: 'ok',
            plugin,
            tile,
            globalConfig: globalCfg,
            data: fetched.data,
          });
          tileStatuses[tileNode.id] = { status: 'ok', summary: fetched.summary };
          return;
        }

        // Fetch failed: check per-tile cache fallback
        const cached = existingCache[tileNode.id];
        if (cached && cached.pluginId === plugin.id && cached.dataConfigHash === dataConfigHash) {
          fallbackCount++;
          const warnMsg = `${plugin.id}/${tile.id} failed (${fetchErr}); using cached data`;
          warnings.push(warnMsg);
          const tileHash = tile.computeContentHash
            ? tile.computeContentHash(cached.data, mergedCfg, { now: opts.now, timezone: opts.timezone })
            : cached.contentHash;
          perTileContentHashes[tileNode.id] = tileHash;
          if (cached.summary) summaryParts.push(`${cached.summary} (cached)`);

          tileInputs.set(tileNode.id, {
            status: 'cached',
            plugin,
            tile,
            globalConfig: globalCfg,
            data: cached.data,
          });
          tileStatuses[tileNode.id] = {
            status: 'cached',
            error: fetchErr ?? 'Fetch failed',
            summary: cached.summary,
          };
          return;
        }

        // Uncached failure
        uncachedFailureCount++;
        const errMsg = fetchErr ?? 'Fetch failed';
        warnings.push(`${plugin.id}/${tile.id}: ${errMsg}`);
        perTileContentHashes[tileNode.id] = `error:${errMsg}`;
        tileInputs.set(tileNode.id, {
          status: 'error',
          plugin,
          tile,
          globalConfig: globalCfg,
          error: errMsg,
        });
        tileStatuses[tileNode.id] = { status: 'error', error: errMsg };
      })
    );

    const layoutCanonical = JSON.stringify({
      style,
      tree,
      tileHashes: Object.keys(perTileContentHashes)
        .sort()
        .map((id) => [id, perTileContentHashes[id]]),
    });
    const contentHash = crypto.createHash('sha256').update(layoutCanonical).digest('hex').slice(0, 24);
    const dedupSummaries = Array.from(new Set(summaryParts)).slice(0, 3);
    const summary =
      dedupSummaries.length > 0
        ? dedupSummaries.join(' · ')
        : `${tileNodes.length} tile(s)`;

    return {
      tileInputs,
      tileStatuses,
      nextTileCache,
      contentHash,
      summary,
      warnings,
      hasAnyErrorOrFallback: uncachedFailureCount > 0 || fallbackCount > 0,
      allConfiguredFailedWithoutCache: configuredCount > 0 && uncachedFailureCount === configuredCount,
    };
  }

  private async archiveAndUploadRendered(
    tag: TagCacheRow,
    sourceLabel: string,
    layoutId: string | null,
    contentHash: string,
    opts: DisplayRenderOptions,
    rendered: PipelineRenderOutput,
    trigger: string,
    persist = true,
    layoutHistoryOpts?: {
      layoutVersion?: number | null;
      recordLayoutHistory?: boolean;
      summary?: string | null;
    }
  ): Promise<{ pushedAt: string; apId: string; apName: string }> {
    this.imageStore.saveImageBlob(
      {
        payloadHash: rendered.payloadHash,
        datatype: rendered.datatype,
        formatLabel: rendered.formatLabel,
        payloadBytes: rendered.payloadBytes,
        rawBytes: rendered.rawBytes,
        width: rendered.logicalWidth,
        height: rendered.logicalHeight,
        colorMode: rendered.effectiveColorMode,
        rotate: opts.rotate,
        dither: opts.dither,
        invert: opts.invert,
        pluginId: sourceLabel,
        contentHash,
      },
      rendered.payload,
      rendered.pngBuffer
    );

    const uploadRes = await this.apManager.uploadRawToTag(tag.mac, rendered.payload, {
      datatype: rendered.datatype,
      lut: rendered.effectiveLut,
      rotate: opts.rotate,
      dither: opts.dither,
      invert: opts.invert,
      ttl: 10,
      persist,
    });

    const pushedAt = new Date().toISOString();
    this.onTagPushed?.(tag.mac);
    this.db.insertDisplayImageHistory({
      mac: tag.mac,
      layoutId,
      sourceLabel,
      apId: uploadRes.apId,
      payloadHash: rendered.payloadHash,
      contentHash,
      trigger,
      lut: rendered.effectiveLut,
      pushedAt,
    });

    if (
      layoutHistoryOpts?.recordLayoutHistory &&
      layoutId &&
      layoutHistoryOpts.layoutVersion != null &&
      this.db.getLayoutVersionRow(layoutId, layoutHistoryOpts.layoutVersion)
    ) {
      this.db.insertLayoutDisplayedContent({
        layoutId,
        layoutVersion: layoutHistoryOpts.layoutVersion,
        mac: tag.mac,
        apId: uploadRes.apId,
        payloadHash: rendered.payloadHash,
        contentHash,
        trigger,
        isMock: false,
        summary: layoutHistoryOpts.summary ?? null,
        displayedAt: pushedAt,
      });
    }

    return { pushedAt, apId: uploadRes.apId, apName: uploadRes.apName };
  }

  async ensureLayoutPreview(layoutId: string): Promise<{
    layout: LayoutDto;
    preview: LayoutDisplayedContentDto;
    generated: boolean;
  }> {
    const layout = this.db.getLayoutRow(layoutId);
    if (!layout) {
      throw new Error(`Layout not found: ${layoutId}`);
    }
    const version = layout.version ?? 1;

    const existing = this.db.getLatestLayoutDisplayedContent(layout.id, version);
    if (existing && this.imageStore.getImageFilePath(existing.payloadHash, 'png')) {
      return {
        layout: this.db.toLayoutDto(layout),
        preview: existing,
        generated: false,
      };
    }

    const key = `${layout.id}:v${version}`;
    let pending = this.mockPreviewInFlight.get(key);
    let ownsFlight = false;
    if (!pending) {
      ownsFlight = true;
      pending = (async () => {
        const settings = this.db.getSettings();
        const now = new Date();
        const canvas = normalizeLayoutCanvas(JSON.parse(layout.canvas_json));
        const { tree, style } = parseLayoutTreeAndStyle(layout);

        const scenarioMap: Record<string, string> = {};
        for (const tile of collectTileNodes(tree)) {
          if (tile.pluginId !== PREDEFINED_IMAGE_PLUGIN_ID) continue;
          const imageId = typeof tile.config?.imageId === 'string' ? tile.config.imageId.trim().toLowerCase() : '';
          if (imageId && this.uploadStore.getImage(imageId)) {
            scenarioMap[tile.id] = 'live';
          }
        }

        const resolved = await this.resolveLayoutTileData(tree, style, {}, {
          now,
          timezone: settings.timezone,
          useMock: true,
          scenarioMap,
        });

        const rendered = await renderLayoutToDisplayPayload({
          tree,
          style,
          tileInputs: resolved.tileInputs,
          hw: {
            width: canvas.width,
            height: canvas.height,
            bufRot: 0,
            bpp: canvas.colorMode === 'bwr' ? 2 : 1,
            hwColor: canvas.colorMode === 'bwr' ? 'BWR' : 'BW',
            capabilities: 8,
            apLut: canvas.colorMode === 'bw' ? 2 : 0,
          },
          opts: {
            colorMode: canvas.colorMode,
            rotate: 0,
            lut: canvas.colorMode === 'bw' ? 2 : 0,
            dither: 0,
            invert: false,
          },
          ctx: {
            now,
            timezone: settings.timezone,
            allowG5Override: true,
            dataDir: this.db.dataDir,
            isPreview: true,
          },
        });

        this.imageStore.saveImageBlob(
          {
            payloadHash: rendered.payloadHash,
            datatype: rendered.datatype,
            formatLabel: rendered.formatLabel,
            payloadBytes: rendered.payloadBytes,
            rawBytes: rendered.rawBytes,
            width: rendered.logicalWidth,
            height: rendered.logicalHeight,
            colorMode: rendered.effectiveColorMode,
            rotate: 0,
            dither: 0,
            invert: false,
            pluginId: layout.name,
            contentHash: resolved.contentHash,
          },
          rendered.payload,
          rendered.pngBuffer
        );

        // Guard against concurrent real push or mid-render layout deletion
        if (!this.db.getLayoutVersionRow(layout.id, version)) {
          return { preview: null, generated: false };
        }
        const recheck = this.db.getLatestLayoutDisplayedContent(layout.id, version);
        if (recheck && this.imageStore.getImageFilePath(recheck.payloadHash, 'png')) {
          return { preview: recheck, generated: false };
        }

        const displayedAt = now.toISOString();
        this.db.insertLayoutDisplayedContent({
          layoutId: layout.id,
          layoutVersion: version,
          mac: null,
          apId: null,
          payloadHash: rendered.payloadHash,
          contentHash: resolved.contentHash,
          trigger: 'mock_preview',
          isMock: true,
          summary: resolved.summary,
          displayedAt,
        });

        const inserted = this.db.getLatestLayoutDisplayedContent(layout.id, version);
        return { preview: inserted, generated: true };
      })().finally(() => {
        this.mockPreviewInFlight.delete(key);
      });
      this.mockPreviewInFlight.set(key, pending);
    }

    const result = await pending;
    const latestRow = this.db.getLayoutRow(layoutId);
    if (!latestRow || !result.preview) {
      throw new Error(`Layout not found: ${layoutId}`);
    }
    return {
      layout: this.db.toLayoutDto(latestRow),
      preview: result.preview,
      generated: ownsFlight ? result.generated : false,
    };
  }

  async getLayoutPreviewPng(
    layoutId: string
  ): Promise<{ png: Uint8Array; isMock: boolean; layoutVersion: number } | null> {
    if (!this.db.getLayoutRow(layoutId)) return null;
    const ensured = await this.ensureLayoutPreview(layoutId);
    const pngPath = this.imageStore.getImageFilePath(ensured.preview.payloadHash, 'png');
    if (!pngPath) return null;
    return {
      png: fs.readFileSync(pngPath),
      isMock: ensured.preview.isMock,
      layoutVersion: ensured.preview.layoutVersion,
    };
  }

  resolveTagEffective(rawMac: string, nowMs = Date.now()): ResolvedLayeredConfig {
    const mac = normalizeMac(rawMac);
    const binding = this.db.getBindingRow(mac);
    return resolveEffectiveTagConfig({
      binding,
      baseSchedule: this.db.parseSchedule(binding?.schedule_json),
      triggerBindings: this.db.parseTriggerBindings(binding?.trigger_bindings_json),
      allTriggers: this.db.listTriggerRows(),
      layoutExists: (id) => Boolean(this.db.getLayoutRow(id)),
      nowMs,
    });
  }

  listTriggers(): TriggerDto[] {
    return this.db.listTriggerRows().map((row) => this.db.toTriggerDto(row));
  }

  async syncFromAp(apId?: string): Promise<{
    tags: TagWithBindingDto[];
    aps: ApStatusDto[];
    apStatus: ApStatusDto;
  }> {
    if (apId) {
      await this.apManager.syncSingleAp(apId);
    } else {
      await this.apManager.syncAllAps();
    }
    return {
      tags: this.listTagsWithBindings(),
      aps: this.apManager.getApStatuses(),
      apStatus: this.apManager.getAggregateApStatus(),
    };
  }

  getApStatuses(): ApStatusDto[] {
    return this.apManager.getApStatuses();
  }

  getApStatus(): ApStatusDto {
    return this.apManager.getAggregateApStatus();
  }

  listTagsWithBindings(filterApId?: string): TagWithBindingDto[] {
    const tags = this.db.listTagCache();
    const layouts = new Map(this.db.listLayoutRows().map((l) => [l.id, l]));
    const apMap = new Map(this.db.listAccessPoints().map((a) => [a.id, a]));
    const apStatusMap = new Map(this.apManager.getApStatuses().map((s) => [s.id, s]));
    const tzDefault = this.db.getSettings().timezone || DEFAULT_TIMEZONE;
    const obsByMac = new Map<string, ApTagObservationRow[]>();
    for (const obs of this.db.listAllObservations()) {
      const mac = normalizeMac(obs.mac);
      const list = obsByMac.get(mac);
      if (list) list.push(obs);
      else obsByMac.set(mac, [obs]);
    }
    const nowMs = Date.now();

    const result: TagWithBindingDto[] = [];
    for (const t of tags) {
      const bRow = this.db.getBindingRow(t.mac);
      const binding = bRow ? this.db.toBindingDto(bRow) : this.db.getDefaultBindingDto(t.mac);
      const layout = binding.layoutId ? layouts.get(binding.layoutId) : undefined;
      const historyCount = this.db.countDisplayImageHistory(t.mac);

      const activeApId = binding.pinnedApId ?? t.active_ap_id ?? null;
      if (filterApId && activeApId !== filterApId) {
        continue;
      }
      const activeAp = activeApId ? apMap.get(activeApId) : undefined;
      const apRouteMode: TagWithBindingDto['apRouteMode'] = binding.pinnedApId
        ? 'pinned'
        : activeApId
          ? 'auto'
          : 'unassigned';

      const apObservations: TagApObservationDto[] = [...(obsByMac.get(t.mac) ?? [])]
        .sort((a, b) => {
          if (a.estimated_last_seen_ms !== b.estimated_last_seen_ms) {
            return b.estimated_last_seen_ms - a.estimated_last_seen_ms;
          }
          return b.rssi - a.rssi;
        })
        .map((obs) => {
          const ap = apMap.get(obs.ap_id);
          const st = apStatusMap.get(obs.ap_id);
          return {
            apId: obs.ap_id,
            apName: ap?.name ?? obs.ap_id,
            apOnline: Boolean(st?.online),
            rssi: obs.rssi,
            lqi: obs.lqi,
            lastSeen: obs.last_seen,
            estimatedLastSeenAt:
              obs.estimated_last_seen_ms > 0 ? new Date(obs.estimated_last_seen_ms).toISOString() : null,
            pending: obs.pending,
            apHash: obs.ap_hash,
            syncedAt: obs.synced_at,
          };
        });

      const layered = resolveEffectiveTagConfig({
        binding: bRow,
        baseSchedule: this.db.parseSchedule(bRow?.schedule_json),
        triggerBindings: binding.triggerBindings,
        allTriggers: this.db.listTriggerRows(),
        layoutExists: (id) => layouts.has(id),
        nowMs,
      });
      const eff = layered.effective;
      const effLayout = eff.layoutId ? layouts.get(eff.layoutId) : undefined;
      const activeTriggers: TagActiveTriggerSummary[] = layered.appliedTriggersDesc.map((l) => ({
        id: l.trigger.id,
        name: l.trigger.name,
        source: l.trigger.source,
        reason: l.trigger.reason,
        priority: l.trigger.priority,
        activatedAt: l.trigger.activated_at ?? new Date(nowMs).toISOString(),
        expiresAt: l.trigger.expires_at,
        overridesSummary: l.overridesSummary,
      }));
      const effectiveConfig: TagEffectiveConfigDto = {
        layoutId: eff.layoutId,
        layoutName: effLayout?.name ?? null,
        schedule: eff.schedule,
        colorMode: eff.colorMode,
        rotate: eff.rotate,
        lut: eff.lut,
        dither: eff.dither,
        invert: eff.invert,
        checkinIntervalSec: eff.checkinIntervalSec,
        livePushEnabled: eff.livePushEnabled,
        livePushCooldownSec: eff.livePushCooldownSec,
        layoutOwnerTriggerId: eff.layoutOwnerTriggerId,
      };

      let previewStatus: TagWithBindingDto['previewStatus'] = 'unbound';
      let currentPreviewUrl: string | null = null;

      const trigState = layered.hasAnyActiveTrigger ? this.db.getTagTriggerState(t.mac) : undefined;
      if (
        layered.hasAnyActiveTrigger &&
        trigState?.effective_layout_id === eff.layoutId &&
        trigState.last_pushed_bitmap_hash &&
        this.imageStore.getImageFilePath(trigState.last_pushed_bitmap_hash, 'png')
      ) {
        const matchesAp = t.ap_hash && t.ap_hash === trigState.last_pushed_bitmap_hash;
        previewStatus = matchesAp ? 'synced' : 'pushed';
        currentPreviewUrl = `/api/images/${trigState.last_pushed_bitmap_hash}.png`;
      } else if (binding.lastPushedBitmapHash && this.imageStore.getImageFilePath(binding.lastPushedBitmapHash, 'png')) {
        const matchesAp = t.ap_hash && t.ap_hash === binding.lastPushedBitmapHash;
        previewStatus = matchesAp ? 'synced' : 'pushed';
        currentPreviewUrl = `/api/images/${binding.lastPushedBitmapHash}.png`;
      } else if (t.ap_hash && this.imageStore.getImageFilePath(t.ap_hash, 'png')) {
        previewStatus = 'synced';
        currentPreviewUrl = `/api/images/${t.ap_hash}.png`;
      } else if (effLayout) {
        previewStatus = 'bound_pending';
        currentPreviewUrl = `/api/tags/${t.mac}/preview?v=${encodeURIComponent(binding.updatedAt + ':' + (effLayout.last_content_hash || 'init'))}`;
      }

      const nextRuns =
        eff.layoutId && eff.schedule ? getNextRunsForSchedule(eff.schedule, tzDefault, 3) : [];

      result.push({
        mac: t.mac,
        alias: t.alias,
        hwType: t.hw_type,
        typeName: t.type_name,
        width: t.width,
        height: t.height,
        hwColor: t.hw_color,
        bpp: t.bpp,
        bufRot: t.buf_rot,
        capabilities: t.capabilities,
        apRotate: t.ap_rotate,
        apLut: t.ap_lut,
        apInvert: t.ap_invert !== 0,
        pullIntervalSec: t.pull_interval_sec ?? 0,
        effectivePullSec: t.effective_pull_sec ?? 40,
        batteryMv: t.battery_mv,
        rssi: t.rssi,
        lqi: t.lqi,
        temperature: t.temperature,
        apHash: t.ap_hash,
        pending: t.pending,
        lastSeen: t.last_seen,
        syncedAt: t.synced_at,
        binding,
        boundLayoutName: layout?.name ?? null,
        nextRuns,
        activeTriggers,
        effectiveConfig,
        activeApId,
        activeApName: activeAp?.name ?? activeApId ?? null,
        apRouteMode,
        apObservations,
        previewStatus,
        currentPreviewUrl,
        historyCount,
      });
    }
    return result;
  }

  async getTagPreviewPng(rawMac: string): Promise<{ png: Uint8Array; source: 'stored' | 'live' } | null> {
    const mac = normalizeMac(rawMac);
    const tag = this.db.getTagCache(mac);
    if (!tag) return null;

    const layered = this.resolveTagEffective(mac);
    const eff = layered.effective;
    const trigState = layered.hasAnyActiveTrigger ? this.db.getTagTriggerState(mac) : undefined;
    const trigHash =
      layered.hasAnyActiveTrigger &&
      trigState?.effective_layout_id === eff.layoutId &&
      trigState.last_pushed_bitmap_hash &&
      this.imageStore.getImageFilePath(trigState.last_pushed_bitmap_hash, 'png')
        ? trigState.last_pushed_bitmap_hash
        : null;

    const binding = this.db.getBindingRow(mac);
    const storedHash =
      trigHash ??
      (binding?.last_pushed_bitmap_hash &&
      this.imageStore.getImageFilePath(binding.last_pushed_bitmap_hash, 'png')
        ? binding.last_pushed_bitmap_hash
        : null) ??
      (tag.ap_hash && this.imageStore.getImageFilePath(tag.ap_hash, 'png') ? tag.ap_hash : null);

    if (storedHash) {
      const p = this.imageStore.getImageFilePath(storedHash, 'png');
      if (p) {
        return { png: fs.readFileSync(p), source: 'stored' };
      }
    }

    if (!eff.layoutId) return null;
    const layout = this.db.getLayoutRow(eff.layoutId);
    if (!layout) return null;

    const settings = this.db.getSettings();
    const { opts: displayOpts, layoutColorMode } = this.resolveLayoutDisplayOptions(layout, eff);
    const { tree, style } = parseLayoutTreeAndStyle(layout);
    const existingCache = this.db.parseLayoutTileCache(layout);
    const now = new Date();

    const resolved = await this.resolveLayoutTileData(tree, style, existingCache, {
      now,
      timezone: settings.timezone,
      isTrigger: layered.hasAnyActiveTrigger,
    });

    const cacheKey = `${mac}:${layout.id}:${resolved.contentHash}:${layoutColorMode}:${JSON.stringify(displayOpts)}`;
    const cached = this.livePreviewCache.get(cacheKey);
    if (cached) {
      return { png: cached.png, source: 'live' };
    }

    const rendered = await renderLayoutToDisplayPayload({
      tree,
      style,
      tileInputs: resolved.tileInputs,
      hw: tagRowToHw(tag),
      opts: displayOpts,
      layoutColorMode,
      ctx: { now, timezone: settings.timezone, dataDir: this.db.dataDir, isPreview: true },
    });

    this.livePreviewCache.set(cacheKey, { key: cacheKey, png: rendered.pngBuffer });
    if (this.livePreviewCache.size > 48) {
      const oldestKey = this.livePreviewCache.keys().next().value;
      if (oldestKey) this.livePreviewCache.delete(oldestKey);
    }
    return { png: rendered.pngBuffer, source: 'live' };
  }

  async previewLayoutDraft(req: LayoutPreviewRequest): Promise<LayoutPreviewResponse> {
    const settings = this.db.getSettings();
    const now = new Date();
    const canvas = normalizeLayoutCanvas(req.canvas);
    const style = normalizeLayoutStyle(req.style);
    const tree = normalizeLayoutNode(req.tree);

    const layoutRow = req.layoutId ? this.db.getLayoutRow(req.layoutId) : undefined;
    const existingCache = layoutRow ? this.db.parseLayoutTileCache(layoutRow) : {};

    const resolved = await this.resolveLayoutTileData(tree, style, existingCache, {
      now,
      timezone: settings.timezone,
      useMock: Boolean(req.useMock),
      scenarioMap: req.scenarioMap,
    });

    const dither: DitherMode = req.dither ?? 0;
    const invert = Boolean(req.invert);
    const rendered = await renderLayoutToDisplayPayload({
      tree,
      style,
      tileInputs: resolved.tileInputs,
      hw: {
        width: canvas.width,
        height: canvas.height,
        bufRot: 0,
        bpp: canvas.colorMode === 'bwr' ? 2 : 1,
        hwColor: canvas.colorMode === 'bwr' ? 'BWR' : 'BW',
        capabilities: 8,
        apLut: canvas.colorMode === 'bw' ? 2 : 0,
      },
      opts: {
        colorMode: canvas.colorMode,
        rotate: 0,
        lut: canvas.colorMode === 'bw' ? 2 : 0,
        dither,
        invert,
      },
      ctx: {
        now,
        timezone: settings.timezone,
        allowG5Override: true,
        dataDir: this.db.dataDir,
        isPreview: true,
      },
    });

    const savedPct =
      rendered.rawBytes > 0
        ? Math.round((1 - rendered.payloadBytes / rendered.rawBytes) * 1000) / 10
        : 0;

    return {
      width: rendered.logicalWidth,
      height: rendered.logicalHeight,
      colorMode: rendered.effectiveColorMode,
      datatype: rendered.datatype,
      formatLabel: rendered.formatLabel,
      payloadBytes: rendered.payloadBytes,
      rawBytes: rendered.rawBytes,
      savedPct,
      payloadHash: rendered.payloadHash,
      contentHash: resolved.contentHash,
      summary: resolved.summary,
      warnings: resolved.warnings,
      renderedAt: now.toISOString(),
      pngDataUrl: `data:image/png;base64,${Buffer.from(rendered.pngBuffer).toString('base64')}`,
      tileRects: rendered.tileRects,
      dividers: rendered.dividers,
      tileStatuses: resolved.tileStatuses,
      textHitBoxes: rendered.textHitBoxes,
    };
  }

  async pushLayoutDraftToTag(req: {
    mac: string;
    layoutId?: string;
    canvas?: Partial<LayoutCanvasSpec>;
    tree: LayoutNode;
    style?: Partial<LayoutStyle>;
    useMock?: boolean;
    scenarioMap?: Record<string, string>;
    colorMode?: ColorOverride;
    rotate?: Rotation;
    dither?: DitherMode;
    invert?: boolean;
    lut?: number;
  }): Promise<{
    mac: string;
    apId: string;
    apName: string;
    payloadHash: string;
    payloadBytes: number;
    formatLabel: string;
    pngUrl: string;
  }> {
    const mac = normalizeMac(req.mac);
    const tag = this.db.getTagCache(mac);
    if (!tag) throw new Error(`Tag not found: ${mac}`);

    const settings = this.db.getSettings();
    const now = new Date();
    const style = normalizeLayoutStyle(req.style);
    const tree = normalizeLayoutNode(req.tree);
    const layoutRow = req.layoutId ? this.db.getLayoutRow(req.layoutId) : undefined;
    const existingCache = layoutRow ? this.db.parseLayoutTileCache(layoutRow) : {};
    const layoutColorMode: 'bw' | 'bwr' = req.canvas
      ? normalizeLayoutCanvas(req.canvas).colorMode
      : layoutRow
        ? normalizeLayoutCanvas(JSON.parse(layoutRow.canvas_json)).colorMode
        : 'bwr';

    const resolved = await this.resolveLayoutTileData(tree, style, existingCache, {
      now,
      timezone: settings.timezone,
      useMock: Boolean(req.useMock),
      scenarioMap: req.scenarioMap,
    });

    const binding = this.db.getBindingRow(mac);
    const baseOpts: DisplayRenderOptions = {
      colorMode: normalizeColorMode(req.colorMode ?? binding?.color_mode),
      rotate: normalizeRotation(req.rotate ?? binding?.rotate, 0),
      lut: normalizeLut(req.lut !== undefined ? req.lut : binding?.lut, 1),
      dither: normalizeDither(req.dither ?? binding?.dither, 0),
      invert: req.invert !== undefined ? req.invert : (binding ? binding.invert !== 0 : false),
    };

    const rendered = await renderLayoutToDisplayPayload({
      tree,
      style,
      tileInputs: resolved.tileInputs,
      hw: tagRowToHw(tag),
      opts: baseOpts,
      layoutColorMode,
      ctx: { now, timezone: settings.timezone, dataDir: this.db.dataDir, isPreview: false },
    });

    const sourceLabel = layoutRow?.name ?? 'preview-layout';
    const pushedRes = await this.archiveAndUploadRendered(
      tag,
      sourceLabel,
      req.layoutId ?? null,
      resolved.contentHash,
      baseOpts,
      rendered,
      'preview_push',
      true,
      { recordLayoutHistory: false }
    );

    const settingsHash =
      binding?.settings_hash ??
      computeBindingSettingsHash({
        layoutId: binding?.layout_id ?? null,
        colorMode: normalizeColorMode(binding?.color_mode),
        rotate: normalizeRotation(binding?.rotate, 0),
        lut: normalizeLut(binding?.lut, 1),
        dither: normalizeDither(binding?.dither, 0),
        invert: Boolean(binding?.invert),
      });

    this.db.recordBindingPushSuccess(mac, {
      apId: pushedRes.apId,
      contentHash: resolved.contentHash,
      bitmapHash: rendered.payloadHash,
      bytes: rendered.payloadBytes,
      formatLabel: rendered.formatLabel,
      pushedAt: pushedRes.pushedAt,
      settingsHash,
    });

    return {
      mac,
      apId: pushedRes.apId,
      apName: pushedRes.apName,
      payloadHash: rendered.payloadHash,
      payloadBytes: rendered.payloadBytes,
      formatLabel: rendered.formatLabel,
      pngUrl: `/api/images/${rendered.payloadHash}.png`,
    };
  }

  private async evaluateAndPushEffectiveToTag(params: {
    tag: TagCacheRow;
    binding: BindingRow | undefined;
    layered: ResolvedLayeredConfig;
    layout: LayoutRow;
    tree: LayoutNode;
    style: LayoutStyle;
    resolved: ResolvedLayoutFetch;
    nowDate: Date;
    timezone: string;
    trigger: string;
    force: boolean;
    pushMode?: DisplayPushMode;
    reasonKind: 'schedule' | 'manual' | 'ha_live' | 'trigger_change';
  }): Promise<RunDisplayDetailDto> {
    const { tag, binding, layered, layout, tree, style, resolved, nowDate, timezone, trigger, force } = params;
    const effectivePushMode: DisplayPushMode = params.pushMode ?? (force ? 'full' : 'auto');
    const eff = layered.effective;
    const existingState = this.db.getTagTriggerState(tag.mac);

    const { opts: displayOpts, overridden, layoutColorMode } = this.resolveLayoutDisplayOptions(layout, eff);
    const settingsHash = computeBindingSettingsHash({
      layoutId: layout.id,
      colorMode: displayOpts.colorMode,
      rotate: displayOpts.rotate,
      lut: displayOpts.lut,
      dither: displayOpts.dither,
      invert: displayOpts.invert,
    });

    const prePullSec =
      existingState?.pre_trigger_pull_interval_sec !== null &&
      existingState?.pre_trigger_pull_interval_sec !== undefined
        ? existingState.pre_trigger_pull_interval_sec
        : (tag.pull_interval_sec ?? 0);
    let intervalApplied = Boolean(existingState?.trigger_interval_applied);

    if (layered.hasCheckinOverride && eff.checkinIntervalSec >= 0) {
      if ((tag.pull_interval_sec ?? 0) !== eff.checkinIntervalSec || !intervalApplied) {
        await this.applyTagCheckinInterval(tag.mac, eff.checkinIntervalSec);
      }
      intervalApplied = true;
    } else if (intervalApplied) {
      const targetRestore =
        binding && binding.checkin_interval_sec >= 0 ? binding.checkin_interval_sec : prePullSec;
      if ((tag.pull_interval_sec ?? 0) !== targetRestore) {
        await this.applyTagCheckinInterval(tag.mac, targetRestore);
      }
      intervalApplied = false;
    } else if (!layered.hasAnyActiveTrigger && binding && binding.checkin_interval_sec >= 0) {
      if ((tag.pull_interval_sec ?? 0) !== binding.checkin_interval_sec) {
        await this.applyTagCheckinInterval(tag.mac, binding.checkin_interval_sec);
      }
    }

    const targetApId = this.getTargetApIdForTag(tag, binding);
    const useTriggerState = Boolean(existingState);
    const prevLayoutId = useTriggerState ? existingState!.effective_layout_id : (binding?.layout_id ?? null);
    const prevSettingsHash = useTriggerState ? existingState!.effective_settings_hash : (binding?.settings_hash ?? null);
    const prevApId = useTriggerState ? existingState!.last_pushed_ap_id : (binding?.last_pushed_ap_id ?? null);
    const prevContentHash = useTriggerState ? existingState!.last_pushed_content_hash : (binding?.last_pushed_content_hash ?? null);
    const prevBitmapHash = useTriggerState ? existingState!.last_pushed_bitmap_hash : (binding?.last_pushed_bitmap_hash ?? null);
    const prevPushedAt = useTriggerState ? existingState!.last_pushed_at : (binding?.last_pushed_at ?? null);
    const prevPushBytes = useTriggerState ? existingState!.last_push_bytes : (binding?.last_push_bytes ?? null);
    const prevPushFormat = useTriggerState ? existingState!.last_push_format : (binding?.last_push_format ?? null);

    const sameLayoutAndSettings = prevLayoutId === layout.id && prevSettingsHash === settingsHash;
    const sameTargetAp = Boolean(!targetApId || prevApId === targetApId);
    const stage1Key = `${resolved.contentHash}|${settingsHash}`;

    const persistSkipState = (bitmapHashToKeep: string | null, contentHashToKeep: string | null) => {
      if (layered.hasAnyActiveTrigger) {
        this.db.upsertTagTriggerState({
          mac: tag.mac,
          activeTriggerIds: layered.activeTriggerIds,
          effectiveLayoutId: layout.id,
          effectiveSettingsHash: settingsHash,
          lastPushedApId: prevApId,
          lastPushedContentHash: contentHashToKeep,
          lastPushedBitmapHash: bitmapHashToKeep,
          lastPushedAt: prevPushedAt,
          lastPushBytes: prevPushBytes,
          lastPushFormat: prevPushFormat,
          preTriggerBlobHash:
            existingState?.pre_trigger_blob_hash ??
            binding?.last_pushed_bitmap_hash ??
            (tag.ap_hash || null),
          preTriggerPullIntervalSec: prePullSec,
          triggerIntervalApplied: intervalApplied,
        });
      } else if (existingState) {
        this.db.deleteTagTriggerState(tag.mac);
      }
    };

    // Stage 1: Layout contentHash + display settings hash + target AP check
    if (
      !force &&
      effectivePushMode !== 'selective' &&
      sameLayoutAndSettings &&
      sameTargetAp &&
      (prevContentHash === resolved.contentHash || prevContentHash === stage1Key)
    ) {
      persistSkipState(prevBitmapHash, resolved.contentHash);
      return {
        mac: tag.mac,
        alias: tag.alias || tag.mac,
        action: 'skipped',
        reason: 'data_unchanged',
      };
    }

    try {
      const rendered = await renderLayoutToDisplayPayload({
        tree,
        style,
        tileInputs: resolved.tileInputs,
        hw: tagRowToHw(tag),
        opts: displayOpts,
        layoutColorMode,
        ctx: { now: nowDate, timezone, isTrigger: layered.hasAnyActiveTrigger, dataDir: this.db.dataDir },
      });

      // Stage 2: Per-display quantized bitmap hash + target AP check
      if (!force && sameLayoutAndSettings && sameTargetAp && prevBitmapHash === rendered.payloadHash) {
        persistSkipState(rendered.payloadHash, resolved.contentHash);
        return {
          mac: tag.mac,
          alias: tag.alias || tag.mac,
          action: 'skipped',
          reason: 'bitmap_unchanged',
          payloadHash: rendered.payloadHash,
        };
      }

      // Optional multi-region selective G5 delta (0x32) when tag supports CAP_SUPPORTS_SELECTIVE
      // and is cleanly synced with the last pushed preview image.
      let uploadRendered: PipelineRenderOutput = rendered;
      let selectiveFallbackReason: string | undefined;
      const selectiveMode = normalizeSelectiveMode(binding?.selective_mode);
      const selectiveFullInterval = normalizeSelectiveFullInterval(binding?.selective_full_interval, 10);
      const shouldAttemptSelective =
        effectivePushMode === 'selective' ||
        (effectivePushMode === 'auto' &&
          !force &&
          selectiveMode === 'auto' &&
          (selectiveFullInterval === 0 ||
            this.db.countConsecutiveSelectivePushes(tag.mac, selectiveFullInterval) < selectiveFullInterval));

      if (shouldAttemptSelective) {
        if ((tag.capabilities & OEPL_CAP_SUPPORTS_SELECTIVE) === 0) {
          selectiveFallbackReason = 'unsupported_tag';
        } else if (!sameLayoutAndSettings) {
          selectiveFallbackReason = 'layout_or_settings_changed';
        } else if (!sameTargetAp) {
          selectiveFallbackReason = 'ap_changed';
        } else if (prevBitmapHash === null) {
          selectiveFallbackReason = 'no_previous_preview';
        } else if (tag.pending !== 0) {
          selectiveFallbackReason = 'ap_pending';
        } else if (tag.ap_hash !== prevBitmapHash) {
          selectiveFallbackReason = 'tag_not_synced';
        } else {
          const prevPngPath = this.imageStore.getImageFilePath(prevBitmapHash, 'png');
          if (!prevPngPath) {
            selectiveFallbackReason = 'no_previous_preview';
          } else {
            try {
              const prevDecoded = decodePngToRgba(fs.readFileSync(prevPngPath));
              if (
                prevDecoded.width !== rendered.logicalWidth ||
                prevDecoded.height !== rendered.logicalHeight
              ) {
                selectiveFallbackReason = 'preview_size_mismatch';
              } else {
                const sel = encodeSelectiveG5({
                  prevRgba: prevDecoded.rgba,
                  nextRgba: rendered.previewRgba,
                  width: rendered.logicalWidth,
                  height: rendered.logicalHeight,
                  bufRot: tag.buf_rot,
                  rotate: displayOpts.rotate,
                  invert: displayOpts.invert,
                  tileRects: rendered.tileRects.map((tr) => ({
                    x: tr.x,
                    y: tr.y,
                    width: tr.width,
                    height: tr.height,
                  })),
                });
                if (sel.dirtyPixels === 0) {
                  persistSkipState(prevBitmapHash, resolved.contentHash);
                  return {
                    mac: tag.mac,
                    alias: tag.alias || tag.mac,
                    action: 'skipped',
                    reason: 'bitmap_unchanged',
                    payloadHash: prevBitmapHash,
                  };
                }
                if (sel.dirtyRatio <= 0.65) {
                  uploadRendered = {
                    ...rendered,
                    payload: sel.payload,
                    payloadHash: sel.payloadHash,
                    datatype: sel.datatype,
                    formatLabel: sel.formatLabel,
                    payloadBytes: sel.payloadBytes,
                    rawBytes: sel.rawBytes,
                  };
                } else {
                  selectiveFallbackReason = `dirty_ratio_${Math.round(sel.dirtyRatio * 100)}pct`;
                }
              }
            } catch (selErr) {
              selectiveFallbackReason = 'diff_error';
              console.warn(
                `[epaper-hub] Selective G5 diff fallback to full frame for ${tag.mac}: ${formatErrorMessage(selErr)}`
              );
            }
          }
        }
      }

      const sourceLabel = layered.layoutOwnerTrigger
        ? `${layered.layoutOwnerTrigger.name} → ${layout.name}`
        : layout.name;

      const pushedRes = await this.archiveAndUploadRendered(
        tag,
        sourceLabel,
        layout.id,
        resolved.contentHash,
        displayOpts,
        uploadRendered,
        trigger,
        !overridden,
        {
          layoutVersion: layout.version,
          recordLayoutHistory: true,
          summary: resolved.summary,
        }
      );

      if (layered.hasAnyActiveTrigger) {
        this.db.upsertTagTriggerState({
          mac: tag.mac,
          activeTriggerIds: layered.activeTriggerIds,
          effectiveLayoutId: layout.id,
          effectiveSettingsHash: settingsHash,
          lastPushedApId: pushedRes.apId,
          lastPushedContentHash: resolved.contentHash,
          lastPushedBitmapHash: uploadRendered.payloadHash,
          lastPushedAt: pushedRes.pushedAt,
          lastPushBytes: uploadRendered.payloadBytes,
          lastPushFormat: uploadRendered.formatLabel,
          preTriggerBlobHash:
            existingState?.pre_trigger_blob_hash ??
            binding?.last_pushed_bitmap_hash ??
            (tag.ap_hash || null),
          preTriggerPullIntervalSec: prePullSec,
          triggerIntervalApplied: intervalApplied,
        });
      } else {
        if (existingState) this.db.deleteTagTriggerState(tag.mac);
        this.db.recordBindingPushSuccess(tag.mac, {
          apId: pushedRes.apId,
          contentHash: resolved.contentHash,
          bitmapHash: uploadRendered.payloadHash,
          bytes: uploadRendered.payloadBytes,
          formatLabel: uploadRendered.formatLabel,
          pushedAt: pushedRes.pushedAt,
          settingsHash,
        });
      }

      return {
        mac: tag.mac,
        alias: tag.alias || tag.mac,
        action: 'pushed',
        apId: pushedRes.apId,
        apName: pushedRes.apName,
        ...(effectivePushMode === 'selective' && uploadRendered.datatype !== 0x32 && selectiveFallbackReason
          ? { reason: `selective_fallback:${selectiveFallbackReason}` }
          : {}),
        payloadHash: uploadRendered.payloadHash,
        payloadBytes: uploadRendered.payloadBytes,
        formatLabel: uploadRendered.formatLabel,
      };
    } catch (err) {
      const msg = formatErrorMessage(err);
      if (!layered.hasAnyActiveTrigger) {
        this.db.recordBindingPushError(tag.mac, msg);
      }
      return {
        mac: tag.mac,
        alias: tag.alias || tag.mac,
        action: 'error',
        error: msg,
      };
    }
  }

  async runTagEffective(
    rawMac: string,
    trigger: 'schedule' | 'manual' | 'manual_force' | 'manual_selective' | 'api' | 'ha_live' = 'schedule',
    force = false,
    pushMode?: DisplayPushMode
  ): Promise<TriggerRunResult> {
    const mac = normalizeMac(rawMac);
    const effectivePushMode: DisplayPushMode = pushMode ?? (force ? 'full' : 'auto');
    const tag = this.db.getTagCache(mac);
    if (!tag) {
      return { status: 'error', summary: `Tag not found: ${mac}`, details: [] };
    }
    const binding = this.db.getBindingRow(mac);
    const layered = this.resolveTagEffective(mac);
    const eff = layered.effective;

    if (!eff.layoutId) {
      return { status: 'unchanged', summary: `Tag ${mac} is unbound`, details: [] };
    }
    if (trigger === 'schedule' && !eff.schedule) {
      return { status: 'unchanged', summary: `Tag ${mac} schedule paused`, details: [] };
    }

    const layout = this.db.getLayoutRow(eff.layoutId);
    if (!layout) {
      return { status: 'error', summary: `Effective layout ${eff.layoutId} not found`, details: [] };
    }

    const startedAt = new Date().toISOString();
    const settings = this.db.getSettings();
    const nowDate = new Date();
    const { tree, style } = parseLayoutTreeAndStyle(layout);
    const existingCache = this.db.parseLayoutTileCache(layout);

    const resolved = await this.resolveLayoutTileData(tree, style, existingCache, {
      now: nowDate,
      timezone: settings.timezone,
      isTrigger: layered.hasAnyActiveTrigger,
      bypassCache: force || effectivePushMode === 'selective' || trigger === 'ha_live',
    });

    this.db.updateLayoutRunState(layout.id, {
      lastRunAt: nowDate.toISOString(),
      lastContentHash: resolved.contentHash,
      tileCache: resolved.nextTileCache,
      lastSummary:
        resolved.warnings.length > 0
          ? `${resolved.summary} [${resolved.warnings[0]}]`
          : resolved.summary,
      lastError: resolved.warnings.length > 0 ? resolved.warnings.join('; ') : null,
    });

    try {
      await this.apManager.syncAllAps({ maxAgeMs: trigger === 'schedule' || trigger === 'ha_live' ? 8_000 : 0 });
    } catch {
      // Proceed using cached tag metadata
    }

    const freshTag = this.db.getTagCache(mac) ?? tag;
    const detail = await this.evaluateAndPushEffectiveToTag({
      tag: freshTag,
      binding,
      layered,
      layout,
      tree,
      style,
      resolved,
      nowDate,
      timezone: settings.timezone,
      trigger,
      force,
      pushMode: effectivePushMode,
      reasonKind: trigger === 'schedule' ? 'schedule' : trigger === 'ha_live' ? 'ha_live' : 'manual',
    });

    const pushed = detail.action === 'pushed' ? 1 : 0;
    const skipped = detail.action === 'skipped' ? 1 : 0;
    const errors = detail.action === 'error' ? 1 : 0;

    let status: 'ok' | 'unchanged' | 'partial' | 'error' = 'ok';
    if (errors > 0) status = 'error';
    else if (resolved.hasAnyErrorOrFallback) status = 'partial';
    else if (pushed === 0) status = 'unchanged';

    const summaryText =
      resolved.warnings.length > 0
        ? `${tag.alias || tag.mac}: ${resolved.summary} · Warnings: ${resolved.warnings.join('; ')}`
        : `${tag.alias || tag.mac}: ${resolved.summary}`;

    this.db.insertRunHistory({
      layoutId: layout.id,
      trigger,
      startedAt,
      finishedAt: new Date().toISOString(),
      status,
      contentHash: resolved.contentHash,
      summary: summaryText,
      displaysEvaluated: 1,
      displaysPushed: pushed,
      displaysSkipped: skipped,
      details: [detail],
    });

    return { status, summary: summaryText, details: [detail] };
  }

  async runTagMain(
    rawMac: string,
    trigger: 'schedule' | 'manual' | 'manual_force' | 'api' = 'schedule',
    force = false
  ): Promise<TriggerRunResult> {
    return this.runTagEffective(rawMac, trigger, force);
  }

  async runLayout(
    layoutId: string,
    trigger: 'schedule' | 'manual' | 'force' | 'api' = 'manual',
    force = false
  ): Promise<TriggerRunResult> {
    const layout = this.db.getLayoutRow(layoutId);
    if (!layout) {
      throw new Error(`Layout not found: ${layoutId}`);
    }

    const startedAt = new Date().toISOString();
    const settings = this.db.getSettings();
    const nowDate = new Date();
    const { tree, style } = parseLayoutTreeAndStyle(layout);
    const existingCache = this.db.parseLayoutTileCache(layout);

    const resolved = await this.resolveLayoutTileData(tree, style, existingCache, {
      now: nowDate,
      timezone: settings.timezone,
      isTrigger: false,
      bypassCache: trigger === 'force' || force,
    });

    this.db.updateLayoutRunState(layout.id, {
      lastRunAt: nowDate.toISOString(),
      lastContentHash: resolved.contentHash,
      tileCache: resolved.nextTileCache,
      lastSummary:
        resolved.warnings.length > 0
          ? `${resolved.summary} [${resolved.warnings[0]}]`
          : resolved.summary,
      lastError: resolved.warnings.length > 0 ? resolved.warnings.join('; ') : null,
    });

    try {
      await this.apManager.syncAllAps({ maxAgeMs: trigger === 'schedule' ? 8_000 : 0 });
    } catch {
      // Proceed using cached tag metadata if AP sync fails momentarily
    }

    const bindings = this.db.listBindingsForLayout(layout.id, true);
    const details: RunDisplayDetailDto[] = [];
    let pushed = 0;
    let skipped = 0;
    let errors = 0;

    for (const binding of bindings) {
      const tag = this.db.getTagCache(binding.mac);
      if (!tag) {
        details.push({
          mac: binding.mac,
          alias: binding.mac,
          action: 'error',
          error: 'Tag not found in AP database',
        });
        errors++;
        continue;
      }

      const layered = this.resolveTagEffective(binding.mac, nowDate.getTime());
      if (layered.effective.layoutId !== layout.id) {
        details.push({
          mac: tag.mac,
          alias: tag.alias || tag.mac,
          action: 'skipped',
          reason: layered.layoutOwnerTrigger
            ? `overridden_by:${layered.layoutOwnerTrigger.id}`
            : 'layout_changed',
        });
        skipped++;
        continue;
      }

      const detail = await this.evaluateAndPushEffectiveToTag({
        tag,
        binding,
        layered,
        layout,
        tree,
        style,
        resolved,
        nowDate,
        timezone: settings.timezone,
        trigger,
        force,
        reasonKind: trigger === 'schedule' ? 'schedule' : 'manual',
      });
      details.push(detail);
      if (detail.action === 'pushed') pushed++;
      else if (detail.action === 'skipped') skipped++;
      else errors++;
    }

    const finishedAt = new Date().toISOString();
    let status: 'ok' | 'unchanged' | 'partial' | 'error' = 'ok';
    if (resolved.allConfiguredFailedWithoutCache && pushed === 0 && bindings.length === 0) {
      status = 'error';
    } else if (errors > 0 && pushed === 0) {
      status = 'error';
    } else if (errors > 0 || resolved.hasAnyErrorOrFallback) {
      status = 'partial';
    } else if (pushed === 0 && bindings.length > 0) {
      status = 'unchanged';
    }

    const summaryText =
      resolved.warnings.length > 0
        ? `${resolved.summary} · Warnings: ${resolved.warnings.join('; ')}`
        : resolved.summary;

    this.db.insertRunHistory({
      layoutId: layout.id,
      trigger,
      startedAt,
      finishedAt,
      status,
      contentHash: resolved.contentHash,
      summary: summaryText,
      displaysEvaluated: bindings.length,
      displaysPushed: pushed,
      displaysSkipped: skipped,
      details,
    });

    return {
      status,
      summary: summaryText,
      details,
    };
  }

  async pushSingleDisplay(
    rawMac: string,
    opts: boolean | { force?: boolean; mode?: DisplayPushMode } = true
  ): Promise<RunDisplayDetailDto> {
    const mac = normalizeMac(rawMac);
    const layered = this.resolveTagEffective(mac);
    if (!layered.effective.layoutId) {
      throw new Error(`Tag ${mac} is not bound to any layout`);
    }
    const mode: DisplayPushMode =
      typeof opts === 'boolean'
        ? opts
          ? 'full'
          : 'auto'
        : (opts.mode ?? (opts.force !== false ? 'full' : 'auto'));
    const res =
      mode === 'full'
        ? await this.runTagEffective(mac, 'manual_force', true, 'full')
        : mode === 'selective'
          ? await this.runTagEffective(mac, 'manual_selective', false, 'selective')
          : await this.runTagEffective(mac, 'manual', false, 'auto');
    const detail = res.details[0];
    if (!detail) {
      throw new Error(res.summary || 'Push failed');
    }
    if (detail.action === 'error') {
      throw new Error(detail.error || 'Push failed');
    }
    return detail;
  }

  async pushArchivedBlobToTag(
    rawMac: string,
    payloadHash: string,
    mode: 'full' | 'selective' = 'full'
  ): Promise<RunDisplayDetailDto> {
    const mac = normalizeMac(rawMac);
    const cleanHash = payloadHash.trim().toLowerCase();
    const tag = this.db.getTagCache(mac);
    if (!tag) {
      throw new Error(`Unknown tag MAC: ${mac}`);
    }
    const blob = this.db.getImageBlob(cleanHash);
    const targetPngPath = this.imageStore.getImageFilePath(cleanHash, 'png');
    if (!blob || !targetPngPath) {
      throw new Error(`Archived image not found: ${cleanHash}`);
    }

    try {
      await this.apManager.syncAllAps({ maxAgeMs: 0 });
    } catch {
      // Proceed with cached tag state if AP sync fails momentarily
    }
    const freshTag = this.db.getTagCache(mac) ?? tag;

    const targetPngBuf = new Uint8Array(fs.readFileSync(targetPngPath));
    const targetDecoded = decodePngToRgba(targetPngBuf);

    let effectiveRotate: Rotation;
    if (targetDecoded.width === freshTag.width && targetDecoded.height === freshTag.height) {
      effectiveRotate = blob.rotate % 2 === 0 ? (blob.rotate as Rotation) : 0;
    } else if (targetDecoded.width === freshTag.height && targetDecoded.height === freshTag.width) {
      effectiveRotate = blob.rotate % 2 === 1 ? (blob.rotate as Rotation) : 1;
    } else {
      throw new Error(
        `Archived image dimensions (${targetDecoded.width}x${targetDecoded.height}) do not match display ${freshTag.width}x${freshTag.height}`
      );
    }

    const binding = this.db.getBindingRow(mac);
    const layered = this.resolveTagEffective(mac);
    const effectiveLut = binding ? normalizeLut(binding.lut, 1) : (freshTag.ap_lut ?? 0);
    const existingState = this.db.getTagTriggerState(mac);
    const prevBitmapHash = existingState
      ? existingState.last_pushed_bitmap_hash
      : (binding?.last_pushed_bitmap_hash ?? (freshTag.ap_hash || null));

    const buildFullPayload = () => {
      const binPath = this.imageStore.getImageFilePath(cleanHash, 'bin');
      if (
        blob.datatype !== 0x32 &&
        binPath &&
        blob.width === targetDecoded.width &&
        blob.height === targetDecoded.height &&
        blob.rotate === effectiveRotate
      ) {
        return {
          payload: new Uint8Array(fs.readFileSync(binPath)),
          payloadHash: blob.payload_hash,
          datatype: blob.datatype,
          formatLabel: blob.format_label,
          payloadBytes: blob.payload_bytes,
          rawBytes: blob.raw_bytes,
          colorMode: (blob.color_mode === 'bw' ? 'bw' : 'bwr') as 'bw' | 'bwr',
          dither: normalizeDither(blob.dither, 0),
          invert: blob.invert !== 0,
        };
      }

      const q = quantizeAndEncode(targetDecoded.rgba, {
        width: freshTag.width,
        height: freshTag.height,
        bufRot: freshTag.buf_rot,
        bpp: freshTag.bpp,
        hwColor: freshTag.hw_color,
        rotate: effectiveRotate,
        dither: 0,
        invert: false,
        allowG5: (freshTag.capabilities & 0x08) !== 0,
        forceBw: blob.color_mode === 'bw',
      });
      return {
        payload: q.payload,
        payloadHash: q.payloadHash,
        datatype: q.datatype,
        formatLabel: q.formatLabel,
        payloadBytes: q.payloadBytes,
        rawBytes: q.rawBytes,
        colorMode: q.effectiveColorMode,
        dither: 0 as DitherMode,
        invert: false,
      };
    };

    let chosen: ReturnType<typeof buildFullPayload> | null = null;
    let selectiveFallbackReason: string | undefined;

    if (mode === 'selective') {
      if ((freshTag.capabilities & OEPL_CAP_SUPPORTS_SELECTIVE) === 0) {
        selectiveFallbackReason = 'unsupported_tag';
      } else if (freshTag.pending !== 0) {
        selectiveFallbackReason = 'ap_pending';
      } else if (!prevBitmapHash) {
        selectiveFallbackReason = 'no_previous_preview';
      } else if (freshTag.ap_hash !== prevBitmapHash) {
        selectiveFallbackReason = 'tag_not_synced';
      } else {
        const prevPngPath = this.imageStore.getImageFilePath(prevBitmapHash, 'png');
        if (!prevPngPath) {
          selectiveFallbackReason = 'no_previous_preview';
        } else {
          const prevDecoded = decodePngToRgba(fs.readFileSync(prevPngPath));
          if (
            prevDecoded.width !== targetDecoded.width ||
            prevDecoded.height !== targetDecoded.height
          ) {
            selectiveFallbackReason = 'preview_size_mismatch';
          } else {
            const sel = encodeSelectiveG5({
              prevRgba: prevDecoded.rgba,
              nextRgba: targetDecoded.rgba,
              width: targetDecoded.width,
              height: targetDecoded.height,
              bufRot: freshTag.buf_rot,
              rotate: effectiveRotate,
              invert: false,
            });
            if (sel.dirtyPixels === 0) {
              return {
                mac: freshTag.mac,
                alias: freshTag.alias || freshTag.mac,
                action: 'skipped',
                reason: 'bitmap_unchanged',
                payloadHash: prevBitmapHash,
              };
            }
            if (sel.dirtyRatio <= 0.65) {
              chosen = {
                payload: sel.payload,
                payloadHash: sel.payloadHash,
                datatype: sel.datatype,
                formatLabel: sel.formatLabel,
                payloadBytes: sel.payloadBytes,
                rawBytes: sel.rawBytes,
                colorMode: (blob.color_mode === 'bw' ? 'bw' : 'bwr') as 'bw' | 'bwr',
                dither: 0 as DitherMode,
                invert: false,
              };
            } else {
              selectiveFallbackReason = `dirty_ratio_${Math.round(sel.dirtyRatio * 100)}pct`;
            }
          }
        }
      }
    }

    if (!chosen) {
      chosen = buildFullPayload();
    }

    this.imageStore.saveImageBlob(
      {
        payloadHash: chosen.payloadHash,
        datatype: chosen.datatype,
        formatLabel: chosen.formatLabel,
        payloadBytes: chosen.payloadBytes,
        rawBytes: chosen.rawBytes,
        width: targetDecoded.width,
        height: targetDecoded.height,
        colorMode: chosen.colorMode,
        rotate: effectiveRotate,
        dither: chosen.dither,
        invert: chosen.invert,
        pluginId: blob.plugin_id,
        contentHash: blob.content_hash,
      },
      chosen.payload,
      targetPngBuf
    );

    const uploadRes = await this.apManager.uploadRawToTag(freshTag.mac, chosen.payload, {
      datatype: chosen.datatype,
      lut: effectiveLut,
      rotate: effectiveRotate,
      dither: chosen.dither,
      invert: chosen.invert,
      ttl: 10,
      persist: !layered.hasAnyActiveTrigger,
    });

    const pushedAt = new Date().toISOString();
    this.onTagPushed?.(freshTag.mac);
    this.db.insertDisplayImageHistory({
      mac: freshTag.mac,
      layoutId: binding?.layout_id ?? null,
      sourceLabel: blob.plugin_id,
      apId: uploadRes.apId,
      payloadHash: chosen.payloadHash,
      contentHash: blob.content_hash,
      trigger: mode === 'selective' ? 'history_selective' : 'history_push',
      lut: effectiveLut,
      pushedAt,
    });

    if (existingState && layered.hasAnyActiveTrigger) {
      this.db.upsertTagTriggerState({
        mac: freshTag.mac,
        activeTriggerIds: layered.activeTriggerIds,
        effectiveLayoutId: existingState.effective_layout_id,
        effectiveSettingsHash: existingState.effective_settings_hash,
        lastPushedApId: uploadRes.apId,
        lastPushedContentHash: blob.content_hash,
        lastPushedBitmapHash: chosen.payloadHash,
        lastPushedAt: pushedAt,
        lastPushBytes: chosen.payloadBytes,
        lastPushFormat: chosen.formatLabel,
        preTriggerBlobHash: existingState.pre_trigger_blob_hash,
        preTriggerPullIntervalSec: existingState.pre_trigger_pull_interval_sec,
        triggerIntervalApplied: Boolean(existingState.trigger_interval_applied),
      });
    } else {
      const settingsHash =
        binding?.settings_hash ??
        computeBindingSettingsHash({
          layoutId: binding?.layout_id ?? null,
          colorMode: normalizeColorMode(binding?.color_mode),
          rotate: normalizeRotation(binding?.rotate, 0),
          lut: normalizeLut(binding?.lut, 1),
          dither: normalizeDither(binding?.dither, 0),
          invert: Boolean(binding?.invert),
        });
      this.db.recordBindingPushSuccess(freshTag.mac, {
        apId: uploadRes.apId,
        contentHash: blob.content_hash,
        bitmapHash: chosen.payloadHash,
        bytes: chosen.payloadBytes,
        formatLabel: chosen.formatLabel,
        pushedAt,
        settingsHash,
      });
    }

    return {
      mac: freshTag.mac,
      alias: freshTag.alias || freshTag.mac,
      action: 'pushed',
      apId: uploadRes.apId,
      apName: uploadRes.apName,
      ...(mode === 'selective' && chosen.datatype !== 0x32 && selectiveFallbackReason
        ? { reason: `selective_fallback:${selectiveFallbackReason}` }
        : {}),
      payloadHash: chosen.payloadHash,
      payloadBytes: chosen.payloadBytes,
      formatLabel: chosen.formatLabel,
    };
  }

  // ── Layered Trigger Orchestration ─────────────────────────────────────

  private async reconcileTag(
    rawMac: string,
    opts: {
      trigger: string;
      force?: boolean;
      nowDate?: Date;
      preResolvedByLayout?: Map<
        string,
        { layoutRow: LayoutRow; tree: LayoutNode; style: LayoutStyle; resolved: ResolvedLayoutFetch; nowDate: Date }
      >;
    }
  ): Promise<RunDisplayDetailDto> {
    const mac = normalizeMac(rawMac);
    const tag = this.db.getTagCache(mac);
    if (!tag) return { mac, alias: mac, action: 'error', error: 'Tag not found in AP database' };

    const nowDate = opts.nowDate ?? new Date();
    const binding = this.db.getBindingRow(mac);
    const existingState = this.db.getTagTriggerState(mac);
    const layered = this.resolveTagEffective(mac, nowDate.getTime());
    const eff = layered.effective;
    const settings = this.db.getSettings();

    // 1. Check-in interval management (always applied regardless of whether screen redraws!)
    const prePullSec =
      existingState?.pre_trigger_pull_interval_sec !== null &&
      existingState?.pre_trigger_pull_interval_sec !== undefined
        ? existingState.pre_trigger_pull_interval_sec
        : (tag.pull_interval_sec ?? 0);
    let intervalApplied = Boolean(existingState?.trigger_interval_applied);

    if (layered.hasCheckinOverride && eff.checkinIntervalSec >= 0) {
      if ((tag.pull_interval_sec ?? 0) !== eff.checkinIntervalSec || !intervalApplied) {
        await this.applyTagCheckinInterval(tag.mac, eff.checkinIntervalSec);
      }
      intervalApplied = true;
    } else if (intervalApplied) {
      const targetRestore =
        binding && binding.checkin_interval_sec >= 0 ? binding.checkin_interval_sec : prePullSec;
      if ((tag.pull_interval_sec ?? 0) !== targetRestore) {
        await this.applyTagCheckinInterval(tag.mac, targetRestore);
      }
      intervalApplied = false;
    } else if (!layered.hasAnyActiveTrigger && binding && binding.checkin_interval_sec >= 0) {
      if ((tag.pull_interval_sec ?? 0) !== binding.checkin_interval_sec) {
        await this.applyTagCheckinInterval(tag.mac, binding.checkin_interval_sec);
      }
    }

    // 2. Determine previously displayed layout/visual settings/AP
    const targetApId = this.getTargetApIdForTag(tag, binding);
    const useTriggerState = Boolean(existingState);
    const prevLayoutId = useTriggerState ? existingState!.effective_layout_id : (binding?.layout_id ?? null);
    const prevSettingsHash = useTriggerState ? existingState!.effective_settings_hash : (binding?.settings_hash ?? null);
    const prevApId = useTriggerState ? existingState!.last_pushed_ap_id : (binding?.last_pushed_ap_id ?? null);
    const prevContentHash = useTriggerState ? existingState!.last_pushed_content_hash : (binding?.last_pushed_content_hash ?? null);
    const prevBitmapHash = useTriggerState ? existingState!.last_pushed_bitmap_hash : (binding?.last_pushed_bitmap_hash ?? null);
    const prevPushedAt = useTriggerState ? existingState!.last_pushed_at : (binding?.last_pushed_at ?? null);
    const prevPushBytes = useTriggerState ? existingState!.last_push_bytes : (binding?.last_push_bytes ?? null);
    const prevPushFormat = useTriggerState ? existingState!.last_push_format : (binding?.last_push_format ?? null);

    // 3. Unbound case (no effective layout)
    if (!eff.layoutId) {
      const priorHash = existingState?.pre_trigger_blob_hash;
      if (layered.hasAnyActiveTrigger) {
        this.db.upsertTagTriggerState({
          mac: tag.mac,
          activeTriggerIds: layered.activeTriggerIds,
          effectiveLayoutId: null,
          effectiveSettingsHash: null,
          lastPushedApId: prevApId,
          lastPushedContentHash: prevContentHash,
          lastPushedBitmapHash: prevBitmapHash,
          lastPushedAt: prevPushedAt,
          lastPushBytes: prevPushBytes,
          lastPushFormat: prevPushFormat,
          preTriggerBlobHash: priorHash ?? (tag.ap_hash || null),
          preTriggerPullIntervalSec: prePullSec,
          triggerIntervalApplied: intervalApplied,
        });
        return { mac: tag.mac, alias: tag.alias || tag.mac, action: 'skipped', reason: 'config_only_unchanged' };
      }

      this.db.deleteTagTriggerState(tag.mac);
      if (priorHash) {
        const blob = this.db.getImageBlob(priorHash);
        const binPath = this.imageStore.getImageFilePath(priorHash, 'bin');
        if (blob && binPath) {
          try {
            const payload = new Uint8Array(fs.readFileSync(binPath));
            const lut = binding?.lut ?? tag.ap_lut ?? 0;
            const uploadRes = await this.apManager.uploadRawToTag(tag.mac, payload, {
              datatype: blob.datatype,
              lut,
              rotate: blob.rotate,
              dither: blob.dither,
              invert: blob.invert !== 0,
              ttl: 10,
            });
            this.db.insertDisplayImageHistory({
              mac: tag.mac,
              layoutId: null,
              sourceLabel: blob.plugin_id,
              apId: uploadRes.apId,
              payloadHash: blob.payload_hash,
              contentHash: blob.content_hash,
              trigger: 'trigger_restore',
              lut,
              pushedAt: new Date().toISOString(),
            });
            return {
              mac: tag.mac,
              alias: tag.alias || tag.mac,
              action: 'pushed',
              apId: uploadRes.apId,
              apName: uploadRes.apName,
              payloadHash: blob.payload_hash,
              payloadBytes: blob.payload_bytes,
              formatLabel: blob.format_label,
            };
          } catch (err) {
            return { mac: tag.mac, alias: tag.alias || tag.mac, action: 'error', error: formatErrorMessage(err) };
          }
        }
      }
      return { mac: tag.mac, alias: tag.alias || tag.mac, action: 'skipped', reason: 'unbound_no_prior_image' };
    }

    const layout = opts.preResolvedByLayout?.get(eff.layoutId)?.layoutRow ?? this.db.getLayoutRow(eff.layoutId);
    if (!layout) {
      return { mac: tag.mac, alias: tag.alias || tag.mac, action: 'error', error: `Layout missing: ${eff.layoutId}` };
    }

    const { opts: displayOpts } = this.resolveLayoutDisplayOptions(layout, eff);
    const visualSettingsHash = computeBindingSettingsHash({
      layoutId: layout.id,
      colorMode: displayOpts.colorMode,
      rotate: displayOpts.rotate,
      lut: displayOpts.lut,
      dither: displayOpts.dither,
      invert: displayOpts.invert,
    });

    const sameLayoutAndSettings = prevLayoutId === layout.id && prevSettingsHash === visualSettingsHash;
    const sameTargetAp = Boolean(!targetApId || prevApId === targetApId);

    // 4. Config-only no-redraw optimization!
    if (!opts.force && sameLayoutAndSettings && sameTargetAp && (prevBitmapHash !== null || Boolean(tag.ap_hash))) {
      if (layered.hasAnyActiveTrigger) {
        this.db.upsertTagTriggerState({
          mac: tag.mac,
          activeTriggerIds: layered.activeTriggerIds,
          effectiveLayoutId: layout.id,
          effectiveSettingsHash: visualSettingsHash,
          lastPushedApId: prevApId,
          lastPushedContentHash: prevContentHash,
          lastPushedBitmapHash: prevBitmapHash,
          lastPushedAt: prevPushedAt,
          lastPushBytes: prevPushBytes,
          lastPushFormat: prevPushFormat,
          preTriggerBlobHash:
            existingState?.pre_trigger_blob_hash ??
            binding?.last_pushed_bitmap_hash ??
            (tag.ap_hash || null),
          preTriggerPullIntervalSec: prePullSec,
          triggerIntervalApplied: intervalApplied,
        });
      } else if (existingState) {
        this.db.deleteTagTriggerState(tag.mac);
      }
      return {
        mac: tag.mac,
        alias: tag.alias || tag.mac,
        action: 'skipped',
        reason: 'config_only_unchanged',
      };
    }

    // 5. Visual / layout changed (or forced) -> fetch (reusing preResolved if available), render, and push
    let pre = opts.preResolvedByLayout?.get(layout.id);
    if (!pre) {
      const parsed = parseLayoutTreeAndStyle(layout);
      const resolved = await this.resolveLayoutTileData(
        parsed.tree,
        parsed.style,
        this.db.parseLayoutTileCache(layout),
        {
          now: nowDate,
          timezone: settings.timezone,
          isTrigger: layered.hasAnyActiveTrigger,
          bypassCache: Boolean(opts.force),
        }
      );
      this.db.updateLayoutRunState(layout.id, {
        lastRunAt: nowDate.toISOString(),
        lastContentHash: resolved.contentHash,
        tileCache: resolved.nextTileCache,
        lastSummary: resolved.summary,
        lastError: resolved.warnings.length > 0 ? resolved.warnings.join('; ') : null,
      });
      pre = { layoutRow: layout, tree: parsed.tree, style: parsed.style, resolved, nowDate };
      opts.preResolvedByLayout?.set(layout.id, pre);
    }

    return this.evaluateAndPushEffectiveToTag({
      tag,
      binding,
      layered,
      layout: pre.layoutRow,
      tree: pre.tree,
      style: pre.style,
      resolved: pre.resolved,
      nowDate: pre.nowDate,
      timezone: settings.timezone,
      trigger: opts.trigger,
      force: Boolean(opts.force),
      reasonKind: 'trigger_change',
    });
  }

  async activateTrigger(
    triggerId: string,
    opts?: ActivateTriggerOptions
  ): Promise<{ trigger: TriggerDto; runResult: TriggerRunResult }> {
    return this.withTriggerLock(async () => {
      const existing = this.db.getTriggerRow(triggerId);
      if (!existing) throw new Error(`Trigger not found: ${triggerId}`);

      const nowDate = new Date();
      const nowIso = nowDate.toISOString();
      const maxActiveSec =
        opts?.maxActiveSec === null
          ? 0
          : opts?.maxActiveSec !== undefined && Number.isFinite(opts.maxActiveSec)
            ? Math.max(0, Math.round(opts.maxActiveSec))
            : existing.max_active_sec;
      const expiresAt =
        maxActiveSec > 0 ? new Date(nowDate.getTime() + maxActiveSec * 1000).toISOString() : null;

      const updatedRow = this.db.setTriggerActiveState(triggerId, {
        active: true,
        source: opts?.source ?? 'api',
        reason: opts?.reason !== undefined ? opts.reason : existing.reason,
        activatedAt: existing.active !== 0 && existing.activated_at ? existing.activated_at : nowIso,
        expiresAt,
      })!;

      this.onScheduleChange?.();

      const startedAt = nowIso;
      const subscribedMacs = this.db.listSubscribedMacsForTrigger(triggerId);
      const preResolvedByLayout = new Map<
        string,
        { layoutRow: LayoutRow; tree: LayoutNode; style: LayoutStyle; resolved: ResolvedLayoutFetch; nowDate: Date }
      >();

      const details: RunDisplayDetailDto[] = [];
      let pushed = 0;
      let skipped = 0;
      let errors = 0;
      let firstLayoutId = `trigger:${triggerId}`;

      for (const mac of subscribedMacs) {
        const layered = this.resolveTagEffective(mac, nowDate.getTime());
        if (layered.effective.layoutId && firstLayoutId.startsWith('trigger:')) {
          firstLayoutId = layered.effective.layoutId;
        }
        const d = await this.reconcileTag(mac, {
          trigger: existing.active !== 0 ? 'trigger_refresh' : 'trigger',
          force: Boolean(opts?.force),
          nowDate,
          preResolvedByLayout,
        });
        details.push(d);
        if (d.action === 'pushed') pushed++;
        else if (d.action === 'skipped') skipped++;
        else errors++;
      }

      this.onTriggersStateChange?.();

      const finishedAt = new Date().toISOString();
      let status: 'ok' | 'unchanged' | 'partial' | 'error' = 'ok';
      if (errors > 0 && pushed === 0) status = 'error';
      else if (errors > 0) status = 'partial';
      else if (pushed === 0 && subscribedMacs.length > 0) status = 'unchanged';

      const summary = `Trigger "${updatedRow.name}" active: pushed ${pushed}/${subscribedMacs.length} tag(s)`;
      this.db.insertRunHistory({
        layoutId: firstLayoutId,
        trigger: 'trigger',
        startedAt,
        finishedAt,
        status,
        contentHash: null,
        summary,
        displaysEvaluated: subscribedMacs.length,
        displaysPushed: pushed,
        displaysSkipped: skipped,
        details,
      });

      return {
        trigger: this.db.toTriggerDto(updatedRow),
        runResult: { status, summary, details },
      };
    });
  }

  async clearTrigger(
    triggerId: string,
    opts?: { trigger?: string }
  ): Promise<{ cleared: boolean; trigger: TriggerDto; restoredTags: RunDisplayDetailDto[] }> {
    return this.withTriggerLock(async () => this.clearTriggerInternal(triggerId, opts));
  }

  private async clearTriggerInternal(
    triggerId: string,
    opts?: { trigger?: string }
  ): Promise<{ cleared: boolean; trigger: TriggerDto; restoredTags: RunDisplayDetailDto[] }> {
    const existing = this.db.getTriggerRow(triggerId);
    if (!existing) {
      throw new Error(`Trigger not found: ${triggerId}`);
    }
    const wasActive = existing.active !== 0;

    const updatedRow = this.db.setTriggerActiveState(triggerId, {
      active: false,
      reason: null,
      activatedAt: null,
      expiresAt: null,
    })!;
    this.onScheduleChange?.();

    const subMacs = this.db.listSubscribedMacsForTrigger(triggerId);
    const stateMacs = this.db.listTagTriggerStatesForTrigger(triggerId).map((s) => normalizeMac(s.mac));
    const affectedMacs = Array.from(new Set([...subMacs, ...stateMacs]));

    if (!wasActive && stateMacs.length === 0) {
      this.onTriggersStateChange?.();
      return {
        cleared: false,
        trigger: this.db.toTriggerDto(updatedRow),
        restoredTags: [],
      };
    }

    const startedAt = new Date().toISOString();
    const preResolvedByLayout = new Map<
      string,
      { layoutRow: LayoutRow; tree: LayoutNode; style: LayoutStyle; resolved: ResolvedLayoutFetch; nowDate: Date }
    >();
    const restoredTags: RunDisplayDetailDto[] = [];
    for (const mac of affectedMacs) {
      const detail = await this.reconcileTag(mac, {
        trigger: opts?.trigger ?? 'trigger_clear',
        force: false,
        preResolvedByLayout,
      });
      restoredTags.push(detail);
    }

    this.onTriggersStateChange?.();

    const pushed = restoredTags.filter((d) => d.action === 'pushed').length;
    const skipped = restoredTags.filter((d) => d.action === 'skipped').length;
    const errors = restoredTags.filter((d) => d.action === 'error').length;

    this.db.insertRunHistory({
      layoutId: `trigger:${triggerId}`,
      trigger: opts?.trigger ?? 'trigger_clear',
      startedAt,
      finishedAt: new Date().toISOString(),
      status:
        errors > 0 && pushed === 0
          ? 'error'
          : errors > 0
            ? 'partial'
            : pushed === 0 && restoredTags.length > 0
              ? 'unchanged'
              : 'ok',
      contentHash: null,
      summary: `Cleared trigger "${existing.name}"; reconciled ${pushed}/${restoredTags.length} tag(s)`,
      displaysEvaluated: restoredTags.length,
      displaysPushed: pushed,
      displaysSkipped: skipped,
      details: restoredTags,
    });

    return {
      cleared: wasActive,
      trigger: this.db.toTriggerDto(updatedRow),
      restoredTags,
    };
  }

  async reconcileTagAfterBindingUpdate(rawMac: string): Promise<void> {
    await this.withTriggerLock(async () => {
      const mac = normalizeMac(rawMac);
      const st = this.db.getTagTriggerState(mac);
      const layered = this.resolveTagEffective(mac);
      if (layered.hasAnyActiveTrigger || st) {
        await this.reconcileTag(mac, {
          trigger: layered.hasAnyActiveTrigger ? 'trigger_handover' : 'trigger_restore',
          force: false,
        });
      }
      this.onTriggersStateChange?.();
    });
  }

  async tickTriggers(nowMs = Date.now()): Promise<void> {
    if (this.tickRunning) return;
    this.tickRunning = true;
    try {
      await this.withTriggerLock(async () => {
        const rows = this.db.listTriggerRows();
        for (const row of rows) {
          if (row.active !== 0 && isTriggerExpired(row, nowMs)) {
            await this.clearTriggerInternal(row.id, { trigger: 'trigger_expired' });
          }
        }
      });
    } finally {
      this.tickRunning = false;
    }
  }
}
