import { Cron } from 'croner';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { CLIENT_DIST_DIR, DATA_DIR, DEFAULT_TIMEZONE } from './config.js';
import { HubDatabase, type AccessPointRow } from './db.js';
import {
  DEFAULT_CLEANUP_CRON,
  runDailyCleanup as runDailyCleanupTask,
  type DailyCleanupOptions,
  type DailyCleanupReport,
} from './engine/cleanup.js';
import { PluginFetchCache } from './engine/fetchCache.js';
import { LiveCaptureStore } from './engine/liveCaptureStore.js';
import { HubRunner } from './engine/runner.js';
import { TagScheduler } from './engine/scheduler.js';
import {
  HA_PLUGIN_ID,
  HomeAssistantService,
  TASKS_PLUGIN_ID,
  type HomeAssistantServiceOptions,
} from './ha/service.js';
import { OeplApClient } from './oepl/client.js';
import { OeplApManager } from './oepl/manager.js';
import { PluginRegistry } from './plugins/registry.js';
import { createApsRouter } from './routes/aps.js';
import { createHaRouter } from './routes/ha.js';
import { createHistoryAndSystemRouter } from './routes/history.js';
import { createLayoutsRouter } from './routes/layouts.js';
import { createPluginsRouter } from './routes/plugins.js';
import { createPreviewRouter } from './routes/preview.js';
import { createTagsRouter } from './routes/tags.js';
import { createTriggersRouter } from './routes/triggers.js';
import { createUploadsRouter } from './routes/uploads.js';
import { ImageStore } from './storage/imageStore.js';
import { UploadStore } from './storage/uploadStore.js';

export interface HubAppContext {
  app: express.Express;
  db: HubDatabase;
  registry: PluginRegistry;
  apClient: OeplApClient;
  apManager: OeplApManager;
  imageStore: ImageStore;
  uploadStore: UploadStore;
  fetchCache: PluginFetchCache;
  liveCaptureStore: LiveCaptureStore;
  runner: HubRunner;
  scheduler: TagScheduler;
  haService: HomeAssistantService;
  runDailyCleanup: (opts?: DailyCleanupOptions) => DailyCleanupReport;
  startBackgroundTasks: () => void;
  shutdown: () => void;
}

export async function createHubApp(options?: {
  dataDir?: string;
  apClient?: OeplApClient;
  apClientFactory?: (ap: AccessPointRow) => OeplApClient;
  skipInitialSync?: boolean;
  fetchCacheTtlMs?: number;
  nowFn?: () => number;
  haOptions?: HomeAssistantServiceOptions;
}): Promise<HubAppContext> {
  const db = new HubDatabase(options?.dataDir ?? DATA_DIR);
  const registry = new PluginRegistry();
  await registry.discover();

  const apClient = options?.apClient ?? new OeplApClient(() => db.getSettings().oeplApUrl);
  const apManager = new OeplApManager(db, {
    singleClientOverride: options?.apClient,
    clientFactory: options?.apClientFactory,
    nowFn: options?.nowFn,
  });
  const imageStore = new ImageStore(db);
  const uploadStore = new UploadStore(db.dataDir);
  const fetchCache = new PluginFetchCache(options?.fetchCacheTtlMs ?? 15_000, options?.nowFn);
  const liveCaptureStore = new LiveCaptureStore(64, 30 * 60_000, undefined, options?.nowFn);
  const runner = new HubRunner(db, registry, apManager, imageStore, uploadStore, fetchCache);
  const haService = new HomeAssistantService(db, runner, fetchCache, options?.haOptions);
  runner.setHaSnapshotProvider((opts) => haService.getStatesSnapshot(opts));
  runner.setHaTodoProvider((opts) => haService.getTodoItems(opts));

  const scheduler = new TagScheduler(db, {
    onTriggerTag: async (mac) => {
      await runner.runTagEffective(mac, 'schedule', false);
    },
  });
  runner.setOnScheduleChange(() => scheduler.reloadAll());
  runner.setOnTriggersStateChange(() => haService.rebuildLiveWatchIndex());
  runner.setOnTagPushed((mac) => haService.recordDisplayedStatesForTag(mac));

  let syncTimer: NodeJS.Timeout | null = null;
  let triggerTimer: NodeJS.Timeout | null = null;
  let cleanupJob: Cron | null = null;

  const executeDailyCleanup = (opts?: DailyCleanupOptions): DailyCleanupReport =>
    runDailyCleanupTask(
      { db, imageStore, runner },
      {
        ...opts,
        nowMs: opts?.nowMs ?? (options?.nowFn ? options.nowFn() : Date.now()),
      }
    );

  const scheduleDailyCleanupJob = () => {
    if (cleanupJob) {
      cleanupJob.stop();
      cleanupJob = null;
    }
    const tz = db.getSettings().timezone || DEFAULT_TIMEZONE;
    cleanupJob = new Cron(DEFAULT_CLEANUP_CRON, { timezone: tz, protect: true }, () => {
      try {
        executeDailyCleanup();
      } catch (err) {
        console.error('[cleanup] Daily cleanup failed:', err);
      }
    });
    const nextRun = cleanupJob.nextRun();
    console.log(
      `[cleanup] Scheduled daily cleanup: "${DEFAULT_CLEANUP_CRON}" (tz=${tz}, next=${nextRun ? nextRun.toISOString() : 'none'})`
    );
  };

  const scheduleSyncTimer = () => {
    if (syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
    const intervalMs = Math.max(15000, db.getSettings().tagSyncIntervalSec * 1000);
    syncTimer = setInterval(() => {
      void runner.syncFromAp();
    }, intervalMs);
    syncTimer.unref?.();
  };

  const app = express();
  app.use(express.json({ limit: '16mb' }));

  app.use(
    '/api/plugins',
    createPluginsRouter(db, registry, fetchCache, {
      onPluginSettingsUpdated: (pluginId) => {
        if (pluginId === HA_PLUGIN_ID) haService.onSettingsUpdated();
        else if (pluginId === TASKS_PLUGIN_ID) haService.rebuildLiveWatchIndex();
      },
      searchHaEntities: (opts) => haService.searchEntities(opts),
      getHaCachedEntity: (entityId) => haService.getCachedEntitySummary(entityId),
      getHaStates: (opts) => haService.getStatesSnapshot(opts),
      getHaTodoItems: (opts) => haService.getTodoItems(opts),
      liveCaptureStore,
    })
  );
  app.use('/api/ha', createHaRouter(haService));
  app.use(
    '/api/layouts',
    createLayoutsRouter(db, scheduler, runner, {
      onLayoutsChanged: () => haService.rebuildLiveWatchIndex(),
      registry,
      getHaCachedEntity: (entityId) => haService.getCachedEntitySummary(entityId),
    })
  );
  app.use(
    '/api/triggers',
    createTriggersRouter(db, scheduler, runner, {
      onTriggersChanged: () => {
        haService.reloadRules();
        haService.rebuildLiveWatchIndex();
      },
      getHaRuleMatched: (triggerId) => haService.getHaRuleMatched(triggerId),
    })
  );
  app.use('/api/aps', createApsRouter(db, apManager, runner));
  app.use(
    '/api/tags',
    createTagsRouter(db, runner, scheduler, {
      onBindingChanged: () => haService.rebuildLiveWatchIndex(),
    })
  );
  app.use(
    '/api/preview',
    createPreviewRouter(db, registry, fetchCache, {
      getHaStates: (opts) => haService.getStatesSnapshot(opts),
      getHaTodoItems: (opts) => haService.getTodoItems(opts),
      liveCaptureStore,
    })
  );
  app.use('/api/uploads', createUploadsRouter(uploadStore));
  app.use(
    '/api',
    createHistoryAndSystemRouter(db, registry, runner, imageStore, () => {
      if (syncTimer) scheduleSyncTimer();
      if (cleanupJob) scheduleDailyCleanupJob();
    })
  );

  if (fs.existsSync(CLIENT_DIST_DIR)) {
    app.use(express.static(CLIENT_DIST_DIR));
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.sendFile(path.join(CLIENT_DIST_DIR, 'index.html'));
    });
  }

  const startBackgroundTasks = () => {
    scheduler.reloadAll();
    if (!options?.skipInitialSync) {
      void runner.syncFromAp();
    }
    scheduleSyncTimer();
    scheduleDailyCleanupJob();

    if (options?.haOptions?.enableAutoConnect !== false) {
      haService.start();
    }

    triggerTimer = setInterval(() => {
      void runner.tickTriggers();
    }, 15_000);
    triggerTimer.unref?.();
  };

  const shutdown = () => {
    if (syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
    if (triggerTimer) {
      clearInterval(triggerTimer);
      triggerTimer = null;
    }
    if (cleanupJob) {
      cleanupJob.stop();
      cleanupJob = null;
    }
    haService.shutdown();
    scheduler.stopAll();
    db.close();
  };

  return {
    app,
    db,
    registry,
    apClient,
    apManager,
    imageStore,
    uploadStore,
    fetchCache,
    liveCaptureStore,
    runner,
    scheduler,
    haService,
    runDailyCleanup: executeDailyCleanup,
    startBackgroundTasks,
    shutdown,
  };
}
