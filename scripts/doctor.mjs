import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function resolveDefaultDataDir() {
  if (process.env.LIQORA_DATA_DIR && process.env.LIQORA_DATA_DIR.trim().length > 0) {
    return path.resolve(process.env.LIQORA_DATA_DIR.trim());
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'LIQORA');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'LIQORA');
  }
  const xdgDataHome = process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share');
  return path.join(xdgDataHome, 'liqora');
}

function parseSimpleDotEnv(filePath) {
  const parsed = {};
  if (!fs.existsSync(filePath)) {
    return parsed;
  }
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    parsed[key] = value;
  }
  return parsed;
}

function main() {
  const errors = [];
  const warnings = [];

  // 1. Node 22 LTS check
  const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  if (major !== 22) {
    errors.push(`Node.js 22 LTS required (>=22.0.0 <23.0.0), got ${process.versions.node}`);
  } else {
    console.log(`[PASS] Node.js version: v${process.versions.node}`);
  }

  // 2. pnpm check
  try {
    const pnpmVersion = execFileSync('pnpm', ['--version'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      shell: process.platform === 'win32',
    }).trim();
    console.log(`[PASS] pnpm version: ${pnpmVersion}`);
  } catch (error) {
    errors.push(`pnpm executable check failed: ${String(error)}`);
  }

  // 3. Native better-sqlite3 load check on :memory:
  try {
    const storagePkgJson = path.join(ROOT_DIR, 'packages', 'storage', 'package.json');
    const requireFromStorage = createRequire(storagePkgJson);
    const BetterSqlite3 = requireFromStorage('better-sqlite3');
    const db = new BetterSqlite3(':memory:');
    const row = db.prepare('SELECT sqlite_version() AS version').get();
    db.close();
    console.log(`[PASS] better-sqlite3 loaded cleanly (SQLite ${row.version})`);
  } catch (error) {
    errors.push(`better-sqlite3 native load failed: ${String(error)}`);
  }

  // 4. .env.local untracked check
  try {
    const tracked = execFileSync('git', ['ls-files', '--error-unmatch', '.env.local'], {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    if (tracked.length > 0) {
      errors.push('.env.local is tracked by Git! Untrack it immediately.');
    }
  } catch {
    console.log('[PASS] .env.local is not tracked by Git');
  }

  // 5. LIVE_TRADING_ENABLED default check
  const envLocalPath = path.join(ROOT_DIR, '.env.local');
  const localEnv = parseSimpleDotEnv(envLocalPath);
  const liveTradingFlag =
    process.env.LIVE_TRADING_ENABLED ?? localEnv.LIVE_TRADING_ENABLED ?? 'false';
  if (liveTradingFlag.toLowerCase() === 'true') {
    warnings.push('LIVE_TRADING_ENABLED is set to true in current environment/.env.local.');
  } else {
    console.log('[PASS] LIVE_TRADING_ENABLED=false');
  }

  // 6. Resolved LIQORA_DATA_DIR check (read-only path inspection; never touches real liqora.db)
  const resolvedDataDir = resolveDefaultDataDir();
  console.log(`[INFO] Resolved LIQORA_DATA_DIR: ${resolvedDataDir}`);

  for (const warning of warnings) {
    console.warn(`[WARN] ${warning}`);
  }

  if (errors.length > 0) {
    for (const err of errors) {
      console.error(`[FAIL] ${err}`);
    }
    process.exit(1);
  }

  console.log('doctor: all preflight checks passed.');
}

main();
