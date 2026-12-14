import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const E2E_DATA_DIR = path.join(ROOT_DIR, '.tmp', 'e2e-data');
const VITE_BIN = path.join(ROOT_DIR, 'apps', 'web', 'node_modules', 'vite', 'bin', 'vite.js');

fs.rmSync(E2E_DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(E2E_DATA_DIR, { recursive: true });

const backendEnv = {
  ...process.env,
  NODE_ENV: 'development',
  LIQORA_HOST: '127.0.0.1',
  LIQORA_PORT: '18787',
  LIQORA_DATA_DIR: E2E_DATA_DIR,
  MOCK_SCENARIO: process.env.MOCK_SCENARIO ?? 'normal',
  ALLOWED_HOSTS: '127.0.0.1:18787,localhost:18787',
  PUBLIC_ORIGIN: 'http://127.0.0.1:18787',
  GEMINI_API_KEY: '',
  OLLAMA_BASE_URL: '',
  LIVE_TRADING_ENABLED: 'false',
  BINANCE_TESTNET_ENABLED: 'true',
};

const webEnv = {
  ...process.env,
  LIQORA_BACKEND_URL: 'http://127.0.0.1:18787',
};

const backendProc = spawn(process.execPath, ['apps/backend/dist/server.js'], {
  cwd: ROOT_DIR,
  env: backendEnv,
  stdio: 'inherit',
});

const previewProc = spawn(
  process.execPath,
  [VITE_BIN, 'preview', '--host', '127.0.0.1', '--port', '14173', '--strictPort'],
  {
    cwd: path.join(ROOT_DIR, 'apps', 'web'),
    env: webEnv,
    stdio: 'inherit',
  },
);

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  if (!backendProc.killed) {
    backendProc.kill();
  }
  if (!previewProc.killed) {
    previewProc.kill();
  }
  process.exit(code);
}

backendProc.on('exit', (code) => shutdown(code ?? 1));
previewProc.on('exit', (code) => shutdown(code ?? 1));
process.once('SIGINT', () => shutdown(0));
process.once('SIGTERM', () => shutdown(0));
