import { Router } from 'express';
import type {
  ColorOverride,
  DisplayPushMode,
  DitherMode,
  Rotation,
  ScheduleConfig,
  SelectiveRefreshMode,
  TagTriggerBindingDto,
} from '../../shared/types.js';
import type { HubDatabase } from '../db.js';
import type { HubRunner } from '../engine/runner.js';
import type { TagScheduler } from '../engine/scheduler.js';

export function createTagsRouter(
  db: HubDatabase,
  runner: HubRunner,
  scheduler: TagScheduler,
  opts?: { onBindingChanged?: () => void }
): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const apId = typeof req.query.apId === 'string' && req.query.apId ? req.query.apId : undefined;
    res.json({
      tags: runner.listTagsWithBindings(apId),
      aps: runner.getApStatuses(),
      apStatus: runner.getApStatus(),
    });
  });

  router.post('/sync', async (req, res) => {
    const apId = typeof req.body?.apId === 'string' && req.body.apId ? req.body.apId : undefined;
    if (apId && !db.getAccessPoint(apId)) {
      res.status(404).json({ error: `Access Point not found: ${apId}` });
      return;
    }
    const result = await runner.syncFromAp(apId);
    res.json(result);
  });

  router.put('/:mac/binding', async (req, res) => {
    const mac = req.params.mac;
    const tag = db.getTagCache(mac);
    if (!tag) {
      res.status(404).json({ error: `Unknown tag MAC: ${mac}` });
      return;
    }
    const body = req.body ?? {};
    if (body.layoutId !== undefined && body.layoutId !== null) {
      const layout = db.getLayoutRow(String(body.layoutId));
      if (!layout) {
        res.status(400).json({ error: `Layout not found: ${body.layoutId}` });
        return;
      }
    }

    let binding;
    try {
      binding = db.upsertBinding(mac, {
        layoutId: body.layoutId === undefined ? undefined : body.layoutId,
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        schedule: body.schedule && typeof body.schedule === 'object' ? (body.schedule as ScheduleConfig) : undefined,
        triggerBindings: Array.isArray(body.triggerBindings)
          ? (body.triggerBindings as TagTriggerBindingDto[])
          : undefined,
        colorMode:
          body.colorMode === 'inherit' || body.colorMode === 'bwr' || body.colorMode === 'bw'
            ? (body.colorMode as ColorOverride)
            : body.colorMode === 'auto'
              ? 'inherit'
              : undefined,
        rotate:
          body.rotate !== undefined && [0, 1, 2, 3].includes(Number(body.rotate))
            ? (Number(body.rotate) as Rotation)
            : undefined,
        lut:
          body.lut !== undefined && body.lut !== null && Number.isFinite(Number(body.lut))
            ? Math.max(0, Math.min(4, Math.round(Number(body.lut))))
            : undefined,
        dither:
          body.dither !== undefined && [0, 1, 2].includes(Number(body.dither))
            ? (Number(body.dither) as DitherMode)
            : undefined,
        invert: typeof body.invert === 'boolean' ? body.invert : undefined,
        checkinIntervalSec:
          body.checkinIntervalSec !== undefined && body.checkinIntervalSec !== null
            ? Number(body.checkinIntervalSec)
            : undefined,
        selectiveMode:
          body.selectiveMode === 'auto' || body.selectiveMode === 'full_only'
            ? (body.selectiveMode as SelectiveRefreshMode)
            : undefined,
        selectiveFullInterval:
          body.selectiveFullInterval !== undefined &&
          body.selectiveFullInterval !== null &&
          Number.isFinite(Number(body.selectiveFullInterval))
            ? Number(body.selectiveFullInterval)
            : undefined,
        livePushEnabled: typeof body.livePushEnabled === 'boolean' ? body.livePushEnabled : undefined,
        livePushCooldownSec:
          body.livePushCooldownSec !== undefined && body.livePushCooldownSec !== null
            ? Number(body.livePushCooldownSec)
            : undefined,
        pinnedApId:
          body.pinnedApId === undefined
            ? undefined
            : body.pinnedApId === null || body.pinnedApId === ''
              ? null
              : String(body.pinnedApId),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
      return;
    }

    if (body.pinnedApId !== undefined) {
      db.recomputeEffectiveTags({
        macs: [mac],
        onlineApIds: runner.apManager.getOnlineApIdSet(),
      });
    }

    scheduler.reloadAll();
    const resolved = runner.resolveTagEffective(mac);
    if (body.checkinIntervalSec !== undefined && binding.checkinIntervalSec >= 0 && !resolved.hasCheckinOverride) {
      await runner.applyTagCheckinInterval(mac, binding.checkinIntervalSec);
    }
    if (body.triggerBindings !== undefined) {
      await runner.reconcileTagAfterBindingUpdate(mac);
    }
    opts?.onBindingChanged?.();

    const updatedTag = runner.listTagsWithBindings().find((t) => t.mac === binding.mac);
    res.json({ binding, tag: updatedTag });
  });

  router.post('/:mac/push', async (req, res) => {
    try {
      const rawMode = req.body?.mode;
      if (rawMode !== undefined) {
        if (rawMode !== 'full' && rawMode !== 'auto' && rawMode !== 'selective') {
          res.status(400).json({ error: `Invalid push mode: ${String(rawMode)}` });
          return;
        }
        const detail = await runner.pushSingleDisplay(req.params.mac, { mode: rawMode as DisplayPushMode });
        res.json({ detail });
        return;
      }
      const force = req.body?.force !== undefined ? Boolean(req.body.force) : true;
      const detail = await runner.pushSingleDisplay(req.params.mac, force);
      res.json({ detail });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.post('/:mac/push-blob', async (req, res) => {
    try {
      const payloadHash = typeof req.body?.payloadHash === 'string' ? req.body.payloadHash.trim() : '';
      if (!payloadHash) {
        res.status(400).json({ error: 'payloadHash is required' });
        return;
      }
      const rawMode = req.body?.mode ?? 'full';
      if (rawMode !== 'full' && rawMode !== 'selective') {
        res.status(400).json({ error: `Invalid push mode: ${String(rawMode)}` });
        return;
      }
      const detail = await runner.pushArchivedBlobToTag(req.params.mac, payloadHash, rawMode);
      res.json({ detail });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.get('/:mac/preview', async (req, res) => {
    try {
      const result = await runner.getTagPreviewPng(req.params.mac);
      if (!result) {
        res.status(404).json({ error: 'No preview available for tag' });
        return;
      }
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Preview-Source', result.source);
      res.send(Buffer.from(result.png));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  router.get('/:mac/history', (req, res) => {
    const limit = Math.max(1, Math.min(200, Number(req.query.limit || 50)));
    res.json({ items: db.listDisplayImageHistory(req.params.mac, limit) });
  });

  return router;
}
