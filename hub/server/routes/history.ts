import fs from 'node:fs';
import { Router } from 'express';
import type { HubDatabase } from '../db.js';
import type { HubRunner } from '../engine/runner.js';
import type { PluginRegistry } from '../plugins/registry.js';
import type { ImageStore } from '../storage/imageStore.js';

export function createHistoryAndSystemRouter(
  db: HubDatabase,
  registry: PluginRegistry,
  runner: HubRunner,
  imageStore: ImageStore,
  onSettingsUpdated?: () => void
): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    const aps = runner.getApStatuses();
    const apsEnabled = aps.filter((a) => a.enabled);
    const apsOnline = apsEnabled.filter((a) => a.online).length;
    res.json({
      ok: true,
      service: 'epaper-hub',
      plugins: registry.list().length,
      layouts: db.listLayoutRows().length,
      tags: db.listTagCache().length,
      apOnline: apsOnline > 0,
      apsTotal: aps.length,
      apsEnabled: apsEnabled.length,
      apsOnline,
      time: new Date().toISOString(),
    });
  });

  router.get('/runs', (req, res) => {
    const limit = Math.max(1, Math.min(200, Number(req.query.limit || 50)));
    const layoutId = typeof req.query.layoutId === 'string' && req.query.layoutId ? req.query.layoutId : undefined;
    res.json({ runs: db.listRunHistory(limit, layoutId) });
  });

  router.get('/settings', (_req, res) => {
    res.json({ settings: db.getSettings() });
  });

  router.put('/settings', (req, res) => {
    const settings = db.updateSettings(req.body ?? {});
    onSettingsUpdated?.();
    res.json({ settings });
  });

  router.get('/images/:filename', (req, res) => {
    const m = /^([0-9a-f]{32})\.(png|bin)$/i.exec(req.params.filename);
    if (!m) {
      res.status(400).json({ error: 'Invalid image blob path' });
      return;
    }
    const hash = m[1].toLowerCase();
    const ext = m[2].toLowerCase() as 'png' | 'bin';
    const filePath = imageStore.getImageFilePath(hash, ext);
    if (!filePath) {
      res.status(404).json({ error: 'Image blob not found' });
      return;
    }
    res.setHeader('Content-Type', ext === 'png' ? 'image/png' : 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(fs.readFileSync(filePath));
  });

  return router;
}
