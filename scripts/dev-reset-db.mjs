import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_DIR = path.resolve(ROOT_DIR, '.tmp');
const TARGET_DB = path.resolve(TMP_DIR, 'dev-liqora.db');

function main() {
  if (process.env.LIVE_TRADING_ENABLED === 'true') {
    console.error('ABORT: dev:reset-db cannot run when LIVE_TRADING_ENABLED=true.');
    process.exit(1);
  }
  if (process.env.NODE_ENV === 'production') {
    console.error('ABORT: dev:reset-db cannot run when NODE_ENV=production.');
    process.exit(1);
  }

  // Assert target lies strictly inside <repo>/.tmp/
  const relativeToTmp = path.relative(TMP_DIR, TARGET_DB);
  if (relativeToTmp.startsWith('..') || path.isAbsolute(relativeToTmp)) {
    console.error(`ABORT: Target path ${TARGET_DB} escapes ${TMP_DIR}.`);
    process.exit(1);
  }

  const suffixes = ['', '-wal', '-shm'];
  let removed = 0;
  for (const suffix of suffixes) {
    const filePath = `${TARGET_DB}${suffix}`;
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true });
      removed += 1;
    }
  }

  console.log(`dev:reset-db OK (target=${TARGET_DB}, filesRemoved=${removed})`);
}

main();
