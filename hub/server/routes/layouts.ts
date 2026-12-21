import { Router } from 'express';
import {
  collectTileNodes,
  createEmptyTileNode,
  normalizeLayoutCanvas,
  normalizeLayoutNode,
  normalizeLayoutStyle,
} from '../../shared/layoutTree.js';
import type {
  DitherMode,
  LayoutDisplayOverride,
  LayoutNode,
  LayoutPreviewRequest,
  PluginLookupItem,
  Rotation,
  ScheduleConfig,
} from '../../shared/types.js';
import { DEFAULT_TIMEZONE } from '../config.js';
import { normalizeDisplayOverride, type HubDatabase } from '../db.js';
import type { HubRunner } from '../engine/runner.js';
import { getNextRunsForSchedule, type TagScheduler } from '../engine/scheduler.js';
import type { PluginRegistry } from '../plugins/registry.js';
import { applyConfigDefaults, type HaEntityLookupSummary } from '../plugins/sdk.js';

export function createLayoutsRouter(
  db: HubDatabase,
  scheduler: TagScheduler,
  runner: HubRunner,
  opts?: {
    onLayoutsChanged?: () => void;
    registry?: PluginRegistry;
    getHaCachedEntity?: (entityId: string) => HaEntityLookupSummary | null;
  }
): Router {
  const router = Router();

  const recordLayoutLookupRecents = async (tree: LayoutNode): Promise<void> => {
    const registry = opts?.registry;
    if (!registry) return;
    const tiles = collectTileNodes(tree);
    const timezone = db.getSettings().timezone;
    const recordOne = async (
      pluginId: string,
      fieldKey: string,
      rawValue: unknown,
      params?: Record<string, unknown>
    ) => {
      const val = typeof rawValue === 'string' ? rawValue.trim() : '';
      if (!val) return;
      const plugin = registry.get(pluginId);
      if (!plugin) return;
      let resolved: PluginLookupItem | null = null;
      if (plugin.resolveFieldOption) {
        try {
          const cfg = applyConfigDefaults(plugin.globalConfigSchema, db.getPluginSettings(plugin.id));
          resolved = await plugin.resolveFieldOption(fieldKey, val, {
            timezone,
            dataDir: db.dataDir,
            config: cfg,
            limit: 1,
            params,
            getHaCachedEntity: opts?.getHaCachedEntity,
          });
        } catch {
          resolved = null;
        }
      }
      db.recordPluginRecentPlace(plugin.id, fieldKey, resolved ?? { value: val, label: val });
    };

    for (const tile of tiles) {
      if (!tile.pluginId) continue;
      const plugin = registry.get(tile.pluginId);
      if (!plugin) continue;
      const tileDef = tile.tileType ? plugin.tiles.find((t) => t.id === tile.tileType) : undefined;
      const schemas = [plugin.dataConfigSchema, ...(tileDef ? [tileDef.configSchema] : [])];
      for (const schema of schemas) {
        for (const field of schema) {
          if (field.type === 'string' && field.lookup && field.lookup.recordRecents !== false) {
            await recordOne(plugin.id, field.key, tile.config?.[field.key], field.lookup.params);
          } else if (field.type === 'haEntityList') {
            const rows = tile.config?.[field.key];
            if (Array.isArray(rows)) {
              for (const row of rows) {
                if (row && typeof row === 'object') {
                  await recordOne(plugin.id, 'entityId', (row as Record<string, unknown>).entityId);
                }
              }
            }
          }
        }
      }
    }
  };

  router.get('/', (_req, res) => {
    const layouts = db.listLayoutRows().map((row) => db.toLayoutDto(row));
    res.json({ layouts });
  });

  router.post('/schedule-preview', (req, res) => {
    const schedule = req.body?.schedule as ScheduleConfig | undefined;
    if (!schedule || !schedule.mode) {
      res.status(400).json({ error: 'Invalid schedule payload' });
      return;
    }
    const tz = db.getSettings().timezone || DEFAULT_TIMEZONE;
    res.json({ nextRuns: getNextRunsForSchedule(schedule, tz, 5) });
  });

  router.post('/preview', async (req, res) => {
    try {
      const body = (req.body ?? {}) as LayoutPreviewRequest;
      if (!body.tree || typeof body.tree !== 'object') {
        res.status(400).json({ error: 'Layout tree is required' });
        return;
      }
      const result = await runner.previewLayoutDraft(body);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.post('/push-preview', async (req, res) => {
    try {
      const body = req.body ?? {};
      if (!body.mac || typeof body.mac !== 'string') {
        res.status(400).json({ error: 'Target tag MAC is required' });
        return;
      }
      if (!body.tree || typeof body.tree !== 'object') {
        res.status(400).json({ error: 'Layout tree is required' });
        return;
      }
      const result = await runner.pushLayoutDraftToTag({
        mac: body.mac,
        layoutId: typeof body.layoutId === 'string' ? body.layoutId : undefined,
        canvas: body.canvas && typeof body.canvas === 'object' ? body.canvas : undefined,
        tree: body.tree,
        style: body.style,
        useMock: Boolean(body.useMock),
        scenarioMap: body.scenarioMap,
        colorMode:
          body.colorMode === 'inherit' || body.colorMode === 'bwr' || body.colorMode === 'bw'
            ? body.colorMode
            : body.colorMode === 'auto'
              ? 'inherit'
              : undefined,
        rotate: body.rotate as Rotation | undefined,
        dither: body.dither as DitherMode | undefined,
        invert: body.invert !== undefined ? Boolean(body.invert) : undefined,
        lut:
          body.lut !== undefined && body.lut !== null && Number.isFinite(Number(body.lut))
            ? Math.max(0, Math.min(4, Math.round(Number(body.lut))))
            : undefined,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.post('/', async (req, res) => {
    try {
      const { id, name, canvas, style, tree, displayOverride } = req.body ?? {};
      if (!name || typeof name !== 'string' || !name.trim()) {
        res.status(400).json({ error: 'Layout name is required' });
        return;
      }
      const resolvedTree = tree ? normalizeLayoutNode(tree) : createEmptyTileNode();
      const row = db.createLayout({
        id: typeof id === 'string' ? id : undefined,
        name,
        canvas: normalizeLayoutCanvas(canvas),
        style: normalizeLayoutStyle(style),
        tree: resolvedTree,
        displayOverride: normalizeDisplayOverride(displayOverride as Partial<LayoutDisplayOverride>),
      });
      try {
        await recordLayoutLookupRecents(resolvedTree);
      } catch {
        // non-fatal
      }
      opts?.onLayoutsChanged?.();
      res.status(201).json({ layout: db.toLayoutDto(row) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.put('/:id', async (req, res) => {
    try {
      const existing = db.getLayoutRow(req.params.id);
      if (!existing) {
        res.status(404).json({ error: `Layout not found: ${req.params.id}` });
        return;
      }

      const prevImageIds = runner.collectImageIdsFromTree(normalizeLayoutNode(JSON.parse(existing.tree_json)));
      const { name, canvas, style, tree, displayOverride } = req.body ?? {};

      const updated = db.updateLayout(req.params.id, {
        name,
        canvas,
        style,
        tree,
        displayOverride,
      });
      if (!updated) {
        res.status(404).json({ error: `Layout not found: ${req.params.id}` });
        return;
      }

      for (const oldId of prevImageIds) {
        runner.cleanupUnreferencedUpload(oldId);
      }

      if (tree) {
        try {
          await recordLayoutLookupRecents(normalizeLayoutNode(JSON.parse(updated.tree_json)));
        } catch {
          // non-fatal
        }
      }

      opts?.onLayoutsChanged?.();
      res.json({ layout: db.toLayoutDto(updated) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.delete('/:id', (req, res) => {
    const existing = db.getLayoutRow(req.params.id);
    if (!existing) {
      res.status(404).json({ error: `Layout not found: ${req.params.id}` });
      return;
    }

    const prevImageIds = new Set<string>(
      runner.collectImageIdsFromTree(normalizeLayoutNode(JSON.parse(existing.tree_json)))
    );
    for (const ver of db.listLayoutVersions(req.params.id)) {
      for (const imgId of runner.collectImageIdsFromTree(ver.tree)) {
        prevImageIds.add(imgId);
      }
    }
    const ok = db.deleteLayout(req.params.id);
    for (const imgId of prevImageIds) {
      runner.cleanupUnreferencedUpload(imgId);
    }
    scheduler.reloadAll();
    opts?.onLayoutsChanged?.();
    res.json({ ok });
  });

  router.post('/:id/ensure-preview', async (req, res) => {
    try {
      const result = await runner.ensureLayoutPreview(req.params.id);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.startsWith('Layout not found:') ? 404 : 500;
      res.status(status).json({ error: msg });
    }
  });

  router.get('/:id/preview', async (req, res) => {
    try {
      const result = await runner.getLayoutPreviewPng(req.params.id);
      if (!result) {
        res.status(404).json({ error: `Layout not found: ${req.params.id}` });
        return;
      }
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Layout-Version', String(result.layoutVersion));
      res.setHeader('X-Preview-Mock', result.isMock ? '1' : '0');
      res.send(Buffer.from(result.png));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  router.get('/:id/versions', (req, res) => {
    const existing = db.getLayoutRow(req.params.id);
    if (!existing) {
      res.status(404).json({ error: `Layout not found: ${req.params.id}` });
      return;
    }
    res.json({ versions: db.listLayoutVersions(req.params.id) });
  });

  router.post('/:id/versions/:version/restore', (req, res) => {
    const existing = db.getLayoutRow(req.params.id);
    if (!existing) {
      res.status(404).json({ error: `Layout not found: ${req.params.id}` });
      return;
    }
    const rawVersion = Number(req.params.version);
    if (!Number.isInteger(rawVersion) || rawVersion < 1) {
      res.status(400).json({ error: `Invalid layout version: ${req.params.version}` });
      return;
    }
    const restored = db.restoreLayoutVersion(req.params.id, rawVersion);
    if (!restored) {
      res.status(404).json({ error: `Layout version not found: ${req.params.id} v${rawVersion}` });
      return;
    }
    res.json({ layout: db.toLayoutDto(restored) });
  });

  router.get('/:id/history', (req, res) => {
    const existing = db.getLayoutRow(req.params.id);
    if (!existing) {
      res.status(404).json({ error: `Layout not found: ${req.params.id}` });
      return;
    }
    let version: number | undefined;
    if (req.query.version !== undefined && req.query.version !== '') {
      const parsed = Number(req.query.version);
      if (!Number.isInteger(parsed) || parsed < 1) {
        res.status(400).json({ error: `Invalid version filter: ${String(req.query.version)}` });
        return;
      }
      version = parsed;
    }
    const limit = Math.max(1, Math.min(200, Number(req.query.limit || 60)));
    res.json({
      items: db.listLayoutDisplayedContent(req.params.id, { version, limit }),
      versions: db.listLayoutVersions(req.params.id),
    });
  });

  router.post('/:id/run', async (req, res) => {
    try {
      const force = Boolean(req.body?.force);
      const result = await runner.runLayout(req.params.id, force ? 'force' : 'manual', force);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  return router;
}
