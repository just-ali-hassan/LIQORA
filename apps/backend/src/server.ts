import { createBackendApp } from './app.js';
import { loadBackendConfig } from './config.js';

async function startServer(): Promise<void> {
  const config = loadBackendConfig({ checkGitHygiene: true });
  const handle = await createBackendApp({
    config,
    enableMockTicker: true,
    mockTickIntervalMs: 2_000,
  });

  const shutdown = async (signal: string) => {
    handle.app.log.info({ signal }, 'Graceful shutdown initiated');
    try {
      await handle.close();
      process.exit(0);
    } catch (error) {
      handle.app.log.error(
        { error: error instanceof Error ? error.message : String(error) },
        'Shutdown error',
      );
      process.exit(1);
    }
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  await handle.app.listen({
    host: config.host,
    port: config.port,
  });

  handle.app.log.info(
    {
      host: config.host,
      port: config.port,
      nodeEnv: config.nodeEnv,
      mockScenario: config.mockScenario,
      liveTradingEnabled: config.liveTradingEnabled,
    },
    'LIQORA backend listening',
  );
}

void startServer().catch((err: unknown) => {
  process.stderr.write(
    `LIQORA backend fatal startup error: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
