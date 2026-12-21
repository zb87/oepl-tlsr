import { Router } from 'express';
import type { HubDatabase } from '../db.js';
import type { HubRunner } from '../engine/runner.js';
import type { OeplApManager } from '../oepl/manager.js';

export function createApsRouter(db: HubDatabase, apManager: OeplApManager, runner: HubRunner): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json({ aps: runner.getApStatuses() });
  });

  router.post('/test', async (req, res) => {
    const baseUrl = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl : '';
    if (!baseUrl.trim()) {
      res.status(400).json({ error: 'baseUrl is required' });
      return;
    }
    const result = await apManager.testConnection(baseUrl);
    res.json(result);
  });

  router.post('/', async (req, res) => {
    try {
      const body = req.body ?? {};
      const row = db.createAccessPoint({
        id: typeof body.id === 'string' ? body.id : undefined,
        name: String(body.name ?? ''),
        baseUrl: String(body.baseUrl ?? ''),
        uiUrl: typeof body.uiUrl === 'string' ? body.uiUrl : '',
        enabled: body.enabled === undefined ? true : Boolean(body.enabled),
        sortOrder: body.sortOrder !== undefined ? Number(body.sortOrder) : undefined,
      });

      if (row.enabled !== 0) {
        try {
          await apManager.syncSingleAp(row.id);
        } catch {
          // Status cache already records offline/error state
        }
      }

      const aps = runner.getApStatuses();
      const ap = aps.find((a) => a.id === row.id);
      res.status(201).json({ ap, aps });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.put('/:id', async (req, res) => {
    try {
      const existing = db.getAccessPoint(req.params.id);
      if (!existing) {
        res.status(404).json({ error: `Access Point not found: ${req.params.id}` });
        return;
      }

      const body = req.body ?? {};
      const updated = db.updateAccessPoint(req.params.id, {
        name: body.name !== undefined ? String(body.name) : undefined,
        baseUrl: body.baseUrl !== undefined ? String(body.baseUrl) : undefined,
        uiUrl: body.uiUrl !== undefined ? String(body.uiUrl) : undefined,
        enabled: body.enabled !== undefined ? Boolean(body.enabled) : undefined,
        sortOrder: body.sortOrder !== undefined ? Number(body.sortOrder) : undefined,
      });
      if (!updated) {
        res.status(404).json({ error: `Access Point not found: ${req.params.id}` });
        return;
      }

      const urlChanged = updated.base_url !== existing.base_url;
      const enabledChanged = updated.enabled !== existing.enabled;
      const sortChanged = updated.sort_order !== existing.sort_order;
      if (urlChanged) {
        apManager.invalidateClient(updated.id);
      }

      if (enabledChanged || sortChanged) {
        db.recomputeEffectiveTags({
          onlineApIds: apManager.getOnlineApIdSet(),
          pruneOrphanedUnbound: true,
        });
      }

      if (updated.enabled !== 0 && (urlChanged || (enabledChanged && existing.enabled === 0))) {
        try {
          await apManager.syncSingleAp(updated.id);
        } catch {
          // Status cache already records offline/error state
        }
      }

      const aps = runner.getApStatuses();
      const ap = aps.find((a) => a.id === updated.id);
      res.json({ ap, aps });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.delete('/:id', (req, res) => {
    const existing = db.getAccessPoint(req.params.id);
    if (!existing) {
      res.status(404).json({ error: `Access Point not found: ${req.params.id}` });
      return;
    }
    db.deleteAccessPoint(req.params.id);
    apManager.invalidateClient(req.params.id, true);
    res.json({ ok: true, aps: runner.getApStatuses() });
  });

  router.post('/:id/sync', async (req, res) => {
    const existing = db.getAccessPoint(req.params.id);
    if (!existing) {
      res.status(404).json({ error: `Access Point not found: ${req.params.id}` });
      return;
    }
    const result = await runner.syncFromAp(req.params.id);
    const ap = result.aps.find((a) => a.id === req.params.id);
    res.json({ ap, aps: result.aps, tags: result.tags, apStatus: result.apStatus });
  });

  return router;
}
