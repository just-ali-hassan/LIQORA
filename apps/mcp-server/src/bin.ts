import path from 'node:path';
import { openReadOnlyStorageReader, resolveDataDir } from '@liqora/storage';
import { scrubMcpText } from './scrubber.js';
import { ReadOnlyMcpServer } from './server.js';

function parseDbPathArg(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--db' && typeof argv[i + 1] === 'string') {
      return argv[i + 1];
    }
    if (arg?.startsWith('--db=')) {
      return arg.slice('--db='.length);
    }
  }
  return undefined;
}

function main(): void {
  const cliDb = parseDbPathArg(process.argv.slice(2));
  const envDb = process.env['LIQORA_DB_PATH']?.trim();
  const dbPath =
    cliDb && cliDb.length > 0
      ? path.resolve(cliDb)
      : envDb && envDb.length > 0
        ? path.resolve(envDb)
        : path.join(resolveDataDir(), 'liqora.db');

  let reader;
  try {
    reader = openReadOnlyStorageReader(dbPath);
  } catch (error) {
    const safeMsg = scrubMcpText(error instanceof Error ? error.message : String(error));
    process.stderr.write(
      `${JSON.stringify({ source: 'mcp-readonly', event: 'boot_error', message: safeMsg })}\n`,
    );
    process.exitCode = 1;
    return;
  }

  const server = new ReadOnlyMcpServer({ reader });
  server.start();

  const shutdown = (): void => {
    server.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main();
