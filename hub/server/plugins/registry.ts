import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { MockScenarioMeta, PluginMeta, PluginRecentPlaceDto } from '../../shared/types.js';
import { EXTERNAL_PLUGINS_DIR } from '../config.js';
import { applyConfigDefaults, type EpaperPlugin, type PluginTileDefinition } from './sdk.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function isValidTile(obj: unknown): obj is PluginTileDefinition {
  if (!obj || typeof obj !== 'object') return false;
  const t = obj as Record<string, unknown>;
  return (
    typeof t.id === 'string' &&
    t.id.length > 0 &&
    typeof t.name === 'string' &&
    Array.isArray(t.configSchema) &&
    typeof t.render === 'function'
  );
}

function isValidPlugin(obj: unknown): obj is EpaperPlugin {
  if (!obj || typeof obj !== 'object') return false;
  const p = obj as Record<string, unknown>;
  return (
    typeof p.id === 'string' &&
    p.id.length > 0 &&
    typeof p.name === 'string' &&
    typeof p.version === 'string' &&
    Array.isArray(p.globalConfigSchema) &&
    Array.isArray(p.dataConfigSchema) &&
    Array.isArray(p.tiles) &&
    p.tiles.length > 0 &&
    p.tiles.every(isValidTile) &&
    typeof p.fetchData === 'function'
  );
}

export class PluginRegistry {
  private readonly plugins = new Map<string, EpaperPlugin>();

  async discover(extraDirs: Array<string | null | undefined> = [EXTERNAL_PLUGINS_DIR]): Promise<void> {
    this.plugins.clear();
    const dirsToScan = [__dirname, ...extraDirs.filter((d): d is string => Boolean(d))];

    for (const baseDir of dirsToScan) {
      if (!fs.existsSync(baseDir)) continue;
      const entries = fs.readdirSync(baseDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const pluginDir = path.join(baseDir, entry.name);
        const candidates = ['index.js', 'index.ts'];
        const entryFile = candidates.map((f) => path.join(pluginDir, f)).find((p) => fs.existsSync(p));
        if (!entryFile) continue;

        try {
          const mod = (await import(pathToFileURL(entryFile).href)) as Record<string, unknown>;
          const candidate = mod.default ?? mod.plugin;
          if (isValidPlugin(candidate)) {
            this.plugins.set(candidate.id, candidate);
          } else {
            console.warn(`[plugins] Skipping ${entryFile}: invalid EpaperPlugin export`);
          }
        } catch (err) {
          console.error(`[plugins] Failed loading plugin from ${entryFile}:`, err);
        }
      }
    }
  }

  register(plugin: EpaperPlugin): void {
    this.plugins.set(plugin.id, plugin);
  }

  get(id: string): EpaperPlugin | undefined {
    return this.plugins.get(id);
  }

  getTile(
    pluginId: string,
    tileType: string
  ): { plugin: EpaperPlugin; tile: PluginTileDefinition } | undefined {
    const plugin = this.plugins.get(pluginId);
    if (!plugin) return undefined;
    const tile = plugin.tiles.find((t) => t.id === tileType);
    if (!tile) return undefined;
    return { plugin, tile };
  }

  list(): EpaperPlugin[] {
    return [...this.plugins.values()];
  }

  toPluginMeta(
    p: EpaperPlugin,
    storedGlobalConfig?: Record<string, unknown>,
    recentPlaces?: Record<string, PluginRecentPlaceDto[]>,
    customMocks?: MockScenarioMeta[]
  ): PluginMeta {
    const builtinMocks: MockScenarioMeta[] = (p.mockScenarios ?? []).map((m) => ({
      id: m.id,
      label: m.label,
    }));
    const savedMocks: MockScenarioMeta[] = (customMocks ?? []).map((m) => ({
      id: m.id,
      label: m.label,
      isCustom: true,
      ...(m.updatedAt ? { updatedAt: m.updatedAt } : {}),
    }));
    return {
      id: p.id,
      name: p.name,
      version: p.version,
      description: p.description,
      globalConfigSchema: p.globalConfigSchema,
      globalConfig: applyConfigDefaults(p.globalConfigSchema, storedGlobalConfig),
      dataConfigSchema: p.dataConfigSchema,
      tiles: p.tiles.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        configSchema: t.configSchema,
        recommendedDither: t.recommendedDither,
        defaultMinWidth: t.defaultMinWidth,
        defaultMinHeight: t.defaultMinHeight,
      })),
      mockScenarios: [...builtinMocks, ...savedMocks],
      allowCustomMocks: p.allowCustomMocks !== false,
      recentPlaces: recentPlaces ?? {},
    };
  }

  listMeta(
    getStoredGlobalConfig?: (pluginId: string) => Record<string, unknown> | undefined,
    getRecentPlaces?: (pluginId: string) => Record<string, PluginRecentPlaceDto[]> | undefined,
    getCustomMocks?: (pluginId: string) => MockScenarioMeta[] | undefined
  ): PluginMeta[] {
    return this.list().map((p) =>
      this.toPluginMeta(
        p,
        getStoredGlobalConfig?.(p.id),
        getRecentPlaces?.(p.id),
        getCustomMocks?.(p.id)
      )
    );
  }
}
