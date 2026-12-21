import { createHubApp } from './app.js';
import { HOST, PORT } from './config.js';

async function main() {
  const ctx = await createHubApp();
  ctx.startBackgroundTasks();

  const server = ctx.app.listen(PORT, HOST, () => {
    console.log(
      `[epaper-hub] Listening on http://${HOST}:${PORT} (${ctx.registry.list().length} plugin(s) loaded)`
    );
  });

  const handleSignal = (sig: string) => {
    console.log(`[epaper-hub] Received ${sig}, shutting down...`);
    server.close(() => {
      ctx.shutdown();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
}

main().catch((err) => {
  console.error('[epaper-hub] Fatal startup error:', err);
  process.exit(1);
});
