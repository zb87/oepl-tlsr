import { Router } from 'express';
import type { HomeAssistantService } from '../ha/service.js';

export function createHaRouter(haService: HomeAssistantService): Router {
  const router = Router();

  router.get('/status', (_req, res) => {
    res.json({ status: haService.getStatus() });
  });

  router.post('/test', async (req, res) => {
    const body = req.body ?? {};
    const result = await haService.testConnection({
      baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
      accessToken: typeof body.accessToken === 'string' ? body.accessToken : undefined,
    });
    res.json(result);
  });

  router.get('/entities', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const domain = typeof req.query.domain === 'string' ? req.query.domain : undefined;
    const limit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
    const result = await haService.searchEntities({
      q,
      domain,
      limit: Number.isFinite(limit) ? limit : 50,
    });
    res.json(result);
  });

  router.post('/reconnect', (_req, res) => {
    haService.reconnect();
    res.json({ status: haService.getStatus() });
  });

  return router;
}
