import { Router } from 'express';
import { normalizeTriggerHaRule, type HubDatabase } from '../db.js';
import type { HubRunner } from '../engine/runner.js';
import type { TagScheduler } from '../engine/scheduler.js';
import { isValidTriggerSource } from '../engine/layeredConfig.js';

export function createTriggersRouter(
  db: HubDatabase,
  scheduler: TagScheduler,
  runner: HubRunner,
  opts?: {
    onTriggersChanged?: () => void;
    getHaRuleMatched?: (triggerId: string) => boolean | null;
  }
): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    const triggers = runner.listTriggers().map((t) => ({
      ...t,
      haRuleMatched: opts?.getHaRuleMatched ? opts.getHaRuleMatched(t.id) : null,
    }));
    res.json({ triggers });
  });

  router.post('/', (req, res) => {
    try {
      const { id, name, description, priority, maxActiveSec, haRule } = req.body ?? {};
      if (!name || typeof name !== 'string' || !name.trim()) {
        res.status(400).json({ error: 'Trigger name is required' });
        return;
      }
      const row = db.createTrigger({
        id: typeof id === 'string' ? id : undefined,
        name,
        description: typeof description === 'string' ? description : '',
        priority: priority !== undefined ? Number(priority) : undefined,
        maxActiveSec: maxActiveSec !== undefined ? Number(maxActiveSec) : undefined,
        haRule: haRule !== undefined ? normalizeTriggerHaRule(haRule) : null,
      });
      opts?.onTriggersChanged?.();
      res.status(201).json({
        trigger: db.toTriggerDto(row, {
          haRuleMatched: opts?.getHaRuleMatched ? opts.getHaRuleMatched(row.id) : null,
        }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.put('/:id', (req, res) => {
    try {
      const existing = db.getTriggerRow(req.params.id);
      if (!existing) {
        res.status(404).json({ error: `Trigger not found: ${req.params.id}` });
        return;
      }
      const { name, description, priority, maxActiveSec, haRule } = req.body ?? {};
      const updated = db.updateTrigger(req.params.id, {
        name: typeof name === 'string' ? name : undefined,
        description: typeof description === 'string' ? description : undefined,
        priority: priority !== undefined ? Number(priority) : undefined,
        maxActiveSec: maxActiveSec !== undefined ? Number(maxActiveSec) : undefined,
        haRule:
          haRule === undefined ? undefined : haRule === null ? null : normalizeTriggerHaRule(haRule),
      });
      if (!updated) {
        res.status(404).json({ error: `Trigger not found: ${req.params.id}` });
        return;
      }
      scheduler.reloadAll();
      opts?.onTriggersChanged?.();
      res.json({
        trigger: db.toTriggerDto(updated, {
          haRuleMatched: opts?.getHaRuleMatched ? opts.getHaRuleMatched(updated.id) : null,
        }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  router.delete('/:id', async (req, res) => {
    const existing = db.getTriggerRow(req.params.id);
    if (!existing) {
      res.status(404).json({ error: `Trigger not found: ${req.params.id}` });
      return;
    }
    if (existing.active !== 0) {
      await runner.clearTrigger(req.params.id, { trigger: 'trigger_deleted' });
    }
    const ok = db.deleteTrigger(req.params.id);
    scheduler.reloadAll();
    opts?.onTriggersChanged?.();
    res.json({ ok });
  });

  router.post('/:id/trigger', async (req, res) => {
    try {
      const body = req.body ?? {};
      const source = isValidTriggerSource(body.source) ? body.source : 'api';
      const maxActiveSec =
        body.maxActiveSec === null
          ? null
          : body.maxActiveSec !== undefined
            ? Number(body.maxActiveSec)
            : body.ttlSeconds !== undefined
              ? Number(body.ttlSeconds)
              : undefined;
      const reason =
        body.reason === null ? null : typeof body.reason === 'string' ? body.reason : undefined;
      const force = Boolean(body.force);

      const { trigger, runResult } = await runner.activateTrigger(req.params.id, {
        source,
        reason,
        maxActiveSec,
        force,
      });
      opts?.onTriggersChanged?.();
      res.json({
        ok: true,
        active: true,
        trigger: {
          ...trigger,
          haRuleMatched: opts?.getHaRuleMatched ? opts.getHaRuleMatched(trigger.id) : null,
        },
        runResult,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  const handleClear = async (req: import('express').Request, res: import('express').Response) => {
    try {
      if (!db.getTriggerRow(String(req.params.id))) {
        res.status(404).json({ error: `Trigger not found: ${req.params.id}` });
        return;
      }
      const { cleared, trigger, restoredTags } = await runner.clearTrigger(String(req.params.id), {
        trigger: 'trigger_clear',
      });
      opts?.onTriggersChanged?.();
      res.json({
        ok: true,
        active: false,
        cleared,
        trigger: {
          ...trigger,
          haRuleMatched: opts?.getHaRuleMatched ? opts.getHaRuleMatched(trigger.id) : null,
        },
        restoredTags,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  };

  router.delete('/:id/trigger', handleClear);
  router.post('/:id/clear', handleClear);

  return router;
}
