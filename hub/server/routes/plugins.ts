import { Router } from 'express';
import type { ConfigField, PluginLookupItem, PluginLookupResponse } from '../../shared/types.js';
import type { HubDatabase } from '../db.js';
import type { PluginFetchCache } from '../engine/fetchCache.js';
import {
  CUSTOM_MOCK_ID_PATTERN,
  preparePluginMockData,
  scrubPluginSecrets,
  type LiveCaptureStore,
} from '../engine/liveCaptureStore.js';
import type { PluginRegistry } from '../plugins/registry.js';
import {
  applyConfigDefaults,
  resolveEffectiveDataConfig,
  type EpaperPlugin,
  type HaEntityLookupSummary,
  type PluginContext,
  type PluginLookupContext,
} from '../plugins/sdk.js';

type LookupStringField = Extract<ConfigField, { type: 'string' }> & {
  lookup: NonNullable<Extract<ConfigField, { type: 'string' }>['lookup']>;
};

function findLookupField(plugin: EpaperPlugin, fieldKey: string): LookupStringField | undefined {
  const schemas: ConfigField[][] = [
    plugin.globalConfigSchema,
    plugin.dataConfigSchema,
    ...plugin.tiles.map((t) => t.configSchema),
  ];
  for (const schema of schemas) {
    for (const field of schema) {
      if (field.key === fieldKey && field.type === 'string' && field.lookup) {
        return field as LookupStringField;
      }
    }
  }
  return undefined;
}

function normalizeLookupResult(raw: PluginLookupResponse | PluginLookupItem[]): PluginLookupResponse {
  if (Array.isArray(raw)) {
    return { items: raw };
  }
  return {
    items: Array.isArray(raw?.items) ? raw.items : [],
    ...(typeof raw?.notice === 'string' && raw.notice ? { notice: raw.notice } : {}),
  };
}

export function createPluginsRouter(
  db: HubDatabase,
  registry: PluginRegistry,
  fetchCache: PluginFetchCache,
  opts?: {
    onPluginSettingsUpdated?: (pluginId: string) => void;
    searchHaEntities?: (opts?: { q?: string; domain?: string; limit?: number }) => Promise<{
      connected: boolean;
      entities: HaEntityLookupSummary[];
    }>;
    getHaCachedEntity?: (entityId: string) => HaEntityLookupSummary | null;
    getHaStates?: PluginContext['getHaStates'];
    getHaTodoItems?: PluginContext['getHaTodoItems'];
    liveCaptureStore?: LiveCaptureStore;
  }
): Router {
  const router = Router();

  const buildLookupCtx = (
    pluginConfig: Record<string, unknown>,
    limit: number,
    params?: Record<string, unknown>
  ): PluginLookupContext => ({
    timezone: db.getSettings().timezone,
    dataDir: db.dataDir,
    config: pluginConfig,
    limit,
    params,
    searchHaEntities: opts?.searchHaEntities,
    getHaCachedEntity: opts?.getHaCachedEntity,
  });

  router.get('/', (_req, res) => {
    res.json({
      plugins: registry.listMeta(
        (pluginId) => db.getPluginSettings(pluginId),
        (pluginId) => db.getPluginRecentPlacesMap(pluginId),
        (pluginId) => db.listPluginCustomMockMeta(pluginId)
      ),
    });
  });

  router.put('/:pluginId/settings', async (req, res) => {
    const plugin = registry.get(req.params.pluginId);
    if (!plugin) {
      res.status(404).json({ error: `Plugin not found: ${req.params.pluginId}` });
      return;
    }

    const incoming = req.body?.config && typeof req.body.config === 'object'
      ? (req.body.config as Record<string, unknown>)
      : (req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {});

    const existing = db.getPluginSettings(plugin.id);
    const merged = applyConfigDefaults(plugin.globalConfigSchema, { ...existing, ...incoming });
    // Keep only keys defined in globalConfigSchema
    const clean: Record<string, unknown> = {};
    for (const field of plugin.globalConfigSchema) {
      clean[field.key] = merged[field.key];
    }

    db.upsertPluginSettings(plugin.id, clean);
    fetchCache.invalidatePlugin(plugin.id);
    opts?.onPluginSettingsUpdated?.(plugin.id);

    // Record lookup global values into recent places (best-effort, cache-only resolution)
    for (const field of plugin.globalConfigSchema) {
      if (field.type !== 'string' || !field.lookup || field.lookup.recordRecents === false) continue;
      const val = typeof clean[field.key] === 'string' ? String(clean[field.key]).trim() : '';
      if (!val) continue;
      let resolved: PluginLookupItem | null = null;
      if (plugin.resolveFieldOption) {
        try {
          resolved = await plugin.resolveFieldOption(
            field.key,
            val,
            buildLookupCtx(clean, 1, field.lookup.params)
          );
        } catch {
          resolved = null;
        }
      }
      db.recordPluginRecentPlace(plugin.id, field.key, resolved ?? { value: val, label: val });
    }

    res.json({
      plugin: registry.toPluginMeta(
        plugin,
        clean,
        db.getPluginRecentPlacesMap(plugin.id),
        db.listPluginCustomMockMeta(plugin.id)
      ),
    });
  });

  router.post('/:pluginId/lookup', async (req, res) => {
    const plugin = registry.get(req.params.pluginId);
    if (!plugin) {
      res.status(404).json({ error: `Plugin not found: ${req.params.pluginId}` });
      return;
    }

    const fieldKey = typeof req.body?.fieldKey === 'string' ? req.body.fieldKey.trim() : '';
    const field = fieldKey ? findLookupField(plugin, fieldKey) : undefined;
    if (!field || !plugin.searchFieldOptions) {
      res.status(400).json({ error: `Lookup not supported for ${plugin.id}.${fieldKey || '(missing)'}` });
      return;
    }

    const query = typeof req.body?.query === 'string' ? req.body.query : '';
    const defaultLimit = field.lookup.limit ?? 12;
    const rawLimit = req.body?.limit !== undefined ? Number(req.body.limit) : defaultLimit;
    const limit = Math.max(1, Math.min(50, Math.round(Number.isFinite(rawLimit) ? rawLimit : defaultLimit)));

    // Start from stored global config and overlay ONLY allowlisted context keys
    const stored = db.getPluginSettings(plugin.id);
    const effectiveConfig = applyConfigDefaults(plugin.globalConfigSchema, stored);
    const allowlist = new Set(field.lookup.contextKeys ?? []);
    const incomingCtx =
      req.body?.context && typeof req.body.context === 'object' && !Array.isArray(req.body.context)
        ? (req.body.context as Record<string, unknown>)
        : {};
    for (const key of allowlist) {
      const v = incomingCtx[key];
      if (typeof v === 'string' && v.trim() !== '') {
        effectiveConfig[key] = v.trim();
      }
    }

    const staticParams = field.lookup.params ?? {};
    const runtimeParams =
      req.body?.params && typeof req.body.params === 'object' && !Array.isArray(req.body.params)
        ? (req.body.params as Record<string, unknown>)
        : {};
    const mergedParams = { ...staticParams, ...runtimeParams };

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    try {
      const ctx = buildLookupCtx(effectiveConfig, limit, mergedParams);
      ctx.signal = abortController.signal;
      const result = normalizeLookupResult(await plugin.searchFieldOptions(fieldKey, query, ctx));
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.get('/:pluginId/recents', (req, res) => {
    const plugin = registry.get(req.params.pluginId);
    if (!plugin) {
      res.status(404).json({ error: `Plugin not found: ${req.params.pluginId}` });
      return;
    }
    const fieldKey = typeof req.query.fieldKey === 'string' ? req.query.fieldKey.trim() : '';
    const limit = Math.max(1, Math.min(50, Number(req.query.limit || 10) || 10));
    res.json({
      items: db.listPluginRecentPlaces(plugin.id, fieldKey || undefined, limit),
    });
  });

  router.post('/:pluginId/recents', (req, res) => {
    const plugin = registry.get(req.params.pluginId);
    if (!plugin) {
      res.status(404).json({ error: `Plugin not found: ${req.params.pluginId}` });
      return;
    }
    const fieldKey = typeof req.body?.fieldKey === 'string' ? req.body.fieldKey.trim() : '';
    const value = typeof req.body?.value === 'string' ? req.body.value.trim() : '';
    if (!fieldKey || !value) {
      res.status(400).json({ error: 'fieldKey and value are required' });
      return;
    }
    const label = typeof req.body?.label === 'string' && req.body.label.trim() ? req.body.label.trim() : value;
    const subtitle = typeof req.body?.subtitle === 'string' ? req.body.subtitle.trim() : undefined;
    const badge = typeof req.body?.badge === 'string' ? req.body.badge.trim() : undefined;
    const meta =
      req.body?.meta && typeof req.body.meta === 'object' && !Array.isArray(req.body.meta)
        ? (req.body.meta as Record<string, unknown>)
        : undefined;

    const items = db.recordPluginRecentPlace(plugin.id, fieldKey, {
      value,
      label,
      ...(subtitle ? { subtitle } : {}),
      ...(badge ? { badge } : {}),
      ...(meta ? { meta } : {}),
    });
    res.json({ items });
  });

  router.delete('/:pluginId/recents', (req, res) => {
    const plugin = registry.get(req.params.pluginId);
    if (!plugin) {
      res.status(404).json({ error: `Plugin not found: ${req.params.pluginId}` });
      return;
    }
    const fieldKey = typeof req.query.fieldKey === 'string' ? req.query.fieldKey.trim() : '';
    if (!fieldKey) {
      res.status(400).json({ error: 'fieldKey query parameter is required' });
      return;
    }
    if (req.query.all === '1' || req.query.all === 'true') {
      const deleted = db.clearPluginRecentPlaces(plugin.id, fieldKey);
      res.json({ ok: true, deleted, items: [] });
      return;
    }
    const value = typeof req.query.value === 'string' ? req.query.value.trim() : '';
    if (!value) {
      res.status(400).json({ error: 'value query parameter or all=1 is required' });
      return;
    }
    const deleted = db.deletePluginRecentPlace(plugin.id, fieldKey, value);
    res.json({
      ok: true,
      deleted: deleted ? 1 : 0,
      items: db.listPluginRecentPlaces(plugin.id, fieldKey, 10),
    });
  });

  // ── Persistent Custom Saved Mocks ─────────────────────────────────────

  router.post('/:pluginId/mocks', async (req, res) => {
    const plugin = registry.get(req.params.pluginId);
    if (!plugin) {
      res.status(404).json({ error: `Plugin not found: ${req.params.pluginId}` });
      return;
    }
    if (plugin.allowCustomMocks === false) {
      res.status(400).json({ error: `Plugin "${plugin.name}" does not support saving live data as mock snapshots` });
      return;
    }

    const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
    if (!label || label.length > 80) {
      res.status(400).json({ error: 'Mock scenario label must be between 1 and 80 characters' });
      return;
    }

    const overwriteId = typeof req.body?.overwriteId === 'string' ? req.body.overwriteId.trim() : '';
    if (overwriteId) {
      if (!CUSTOM_MOCK_ID_PATTERN.test(overwriteId)) {
        res.status(400).json({ error: `Invalid custom mock ID: ${overwriteId}` });
        return;
      }
      if (!db.getPluginCustomMock(plugin.id, overwriteId)) {
        res.status(404).json({ error: `Saved mock not found: ${overwriteId}` });
        return;
      }
    }

    const captureId = typeof req.body?.captureId === 'string' ? req.body.captureId.trim() : '';
    const hasConfigFallback = Boolean(
      req.body?.config && typeof req.body.config === 'object' && !Array.isArray(req.body.config)
    );
    const tileConfig = hasConfigFallback ? (req.body.config as Record<string, unknown>) : {};

    let fetched: { data: unknown; contentHash: string; summary?: string } | null = null;
    let sourceConfig: Record<string, unknown> = {};

    if (captureId && opts?.liveCaptureStore) {
      const captured = opts.liveCaptureStore.get(captureId, plugin.id);
      if (captured) {
        fetched = captured.fetched;
        sourceConfig = captured.sanitizedSourceConfig;
      }
    }

    if (!fetched) {
      if (captureId && !hasConfigFallback) {
        res.status(410).json({
          error: 'Live preview snapshot expired — please re-render Live preview and try again',
        });
        return;
      }
      try {
        const settings = db.getSettings();
        const globalConfig = db.getPluginSettings(plugin.id);
        const effectiveDataCfg = resolveEffectiveDataConfig(plugin, globalConfig, tileConfig);
        const cached = await fetchCache.getOrFetch(plugin.id, effectiveDataCfg, () =>
          plugin.fetchData(effectiveDataCfg, {
            timezone: settings.timezone,
            dataDir: db.dataDir,
            getHaStates: opts?.getHaStates,
            getHaTodoItems: opts?.getHaTodoItems,
          })
        );
        fetched = cached.result;
        sourceConfig = scrubPluginSecrets(plugin, effectiveDataCfg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.status(400).json({ error: msg });
        return;
      }
    }

    try {
      const settings = db.getSettings();
      const prepared = preparePluginMockData(plugin, fetched.data, {
        now: new Date(),
        timezone: settings.timezone,
      });
      const row = db.upsertPluginCustomMock({
        id: overwriteId || undefined,
        pluginId: plugin.id,
        label,
        dataJson: prepared.dataJson,
        contentHash: fetched.contentHash || `custom-${Date.now()}`,
        summary: fetched.summary || `Saved mock: ${label}`,
        sourceConfig,
      });
      const updatedMeta = registry.toPluginMeta(
        plugin,
        db.getPluginSettings(plugin.id),
        db.getPluginRecentPlacesMap(plugin.id),
        db.listPluginCustomMockMeta(plugin.id)
      );
      res.status(overwriteId ? 200 : 201).json({
        scenario: {
          id: row.id,
          label: row.label,
          isCustom: true,
          updatedAt: row.updated_at,
        },
        plugin: updatedMeta,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.delete('/:pluginId/mocks/:scenarioId', (req, res) => {
    const plugin = registry.get(req.params.pluginId);
    if (!plugin) {
      res.status(404).json({ error: `Plugin not found: ${req.params.pluginId}` });
      return;
    }
    const scenarioId = String(req.params.scenarioId || '').trim();
    if (!CUSTOM_MOCK_ID_PATTERN.test(scenarioId)) {
      res.status(400).json({ error: `Only saved custom mocks can be deleted: ${scenarioId}` });
      return;
    }
    const deleted = db.deletePluginCustomMock(plugin.id, scenarioId);
    if (!deleted) {
      res.status(404).json({ error: `Saved mock not found: ${scenarioId}` });
      return;
    }
    const updatedMeta = registry.toPluginMeta(
      plugin,
      db.getPluginSettings(plugin.id),
      db.getPluginRecentPlacesMap(plugin.id),
      db.listPluginCustomMockMeta(plugin.id)
    );
    res.json({ ok: true, plugin: updatedMeta });
  });

  return router;
}
