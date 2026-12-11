import path from 'node:path';
import { bootStorage, resolveDataDir } from './index.js';

async function main(): Promise<void> {
  if (process.env['LIVE_TRADING_ENABLED'] === 'true') {
    throw new Error('Refusing db:migrate CLI while LIVE_TRADING_ENABLED=true.');
  }

  const targetDbPath =
    process.env['LIQORA_MIGRATE_DB_PATH']?.trim() || path.join(resolveDataDir(), 'liqora.db');

  const runtime = await bootStorage({ dbPath: targetDbPath });
  try {
    console.log(
      `db:migrate OK (db=${runtime.dbPath}, quickCheck=${runtime.bootStatus.quickCheck}, auditRows=${runtime.bootStatus.auditVerification.checkedRows})`,
    );
  } finally {
    runtime.close();
  }
}

void main();
