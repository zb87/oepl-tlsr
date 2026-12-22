import { Router } from 'express';
import type {
  DitherMode,
  TilePreviewRequest,
  TilePreviewResponse,
} from '../../shared/types.js';
import type { HubDatabase } from '../db.js';
import type { PluginFetchCache } from '../engine/fetchCache.js';
import {
  resolveMockScenarioData,
  type LiveCaptureStore,
} from '../engine/liveCaptureStore.js';
import { renderSingleTilePreview } from '../engine/pipeline.js';
import type { PluginRegistry } from '../plugins/registry.js';
import { resolveEffectiveDataConfig, type PluginContext } from '../plugins/sdk.js';

export function createPreviewRouter(
  db: HubDatabase,
  registry: PluginRegistry,
  fetchCache: PluginFetchCache,
  opts?: {
    getHaStates?: PluginContext['getHaStates'];
    getHaTodoItems?: PluginContext['getHaTodoItems'];
    liveCaptureStore?: LiveCaptureStore;
  }
): Router {
  const router = Router();

  router.post('/tile', async (req, res) => {
    try {
      const body = (req.body ?? {}) as TilePreviewRequest;
      const resolved = registry.getTile(String(body.pluginId || ''), String(body.tileType || ''));
      if (!resolved) {
        res.status(400).json({ error: `Unknown plugin tile: ${body.pluginId}/${body.tileType}` });
        return;
      }

      const { plugin, tile } = resolved;
      const settings = db.getSettings();
      const globalConfig = db.getPluginSettings(plugin.id);
      const tileConfig = body.config && typeof body.config === 'object' ? body.config : {};
      const effectiveDataCfg = resolveEffectiveDataConfig(plugin, globalConfig, tileConfig);

      const scenarioId = body.scenarioId || 'live';
      let fetched: { data: unknown; contentHash: string; summary?: string };
      let liveCaptureId: string | undefined;

      if (scenarioId !== 'live') {
        const resolvedMock = await resolveMockScenarioData(
          plugin,
          scenarioId,
          effectiveDataCfg,
          {
            timezone: settings.timezone,
            dataDir: db.dataDir,
            getHaStates: opts?.getHaStates,
            getHaTodoItems: opts?.getHaTodoItems,
          },
          db
        );
        if (!resolvedMock) {
          res.status(400).json({ error: `Unknown mock scenario: ${scenarioId}` });
          return;
        }
        fetched = resolvedMock;
      } else {
        const cached = await fetchCache.getOrFetch(plugin.id, effectiveDataCfg, () =>
          plugin.fetchData(effectiveDataCfg, {
            timezone: settings.timezone,
            dataDir: db.dataDir,
            getHaStates: opts?.getHaStates,
            getHaTodoItems: opts?.getHaTodoItems,
          })
        );
        fetched = cached.result;
        liveCaptureId = opts?.liveCaptureStore?.record({
          plugin,
          fetched,
          effectiveDataConfig: effectiveDataCfg,
        });
      }

      const now = new Date();
      const width = Math.max(40, Math.min(1200, Math.round(Number(body.width) || 300)));
      const height = Math.max(24, Math.min(900, Math.round(Number(body.height) || 200)));
      const colorMode = body.colorMode === 'bw' ? 'bw' : 'bwr';

      const { pngBuffer, quant, effectiveDither, textHitBoxes } = await renderSingleTilePreview({
        plugin,
        tile,
        globalConfig,
        tileConfig,
        data: fetched.data,
        width,
        height,
        colorMode,
        dither: body.dither as DitherMode | undefined,
        invert: Boolean(body.invert),
        background: body.background ?? 'white',
        padding: body.padding,
        ctx: { now, timezone: settings.timezone, dataDir: db.dataDir },
      });

      const savedPct =
        quant.rawBytes > 0
          ? Math.round((1 - quant.payloadBytes / quant.rawBytes) * 1000) / 10
          : 0;

      const resp: TilePreviewResponse = {
        pluginId: plugin.id,
        tileType: tile.id,
        scenarioId,
        width: quant.logicalWidth,
        height: quant.logicalHeight,
        colorMode: quant.effectiveColorMode,
        dither: effectiveDither,
        datatype: quant.datatype,
        formatLabel: quant.formatLabel,
        payloadBytes: quant.payloadBytes,
        rawBytes: quant.rawBytes,
        savedPct,
        payloadHash: quant.payloadHash,
        contentHash: fetched.contentHash,
        summary: fetched.summary,
        renderedAt: now.toISOString(),
        pngDataUrl: `data:image/png;base64,${Buffer.from(pngBuffer).toString('base64')}`,
        textHitBoxes,
        ...(liveCaptureId ? { liveCaptureId } : {}),
      };
      res.json(resp);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  return router;
}
