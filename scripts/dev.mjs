import { spawn } from 'node:child_process';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const VITE_BIN = path.join(ROOT_DIR, 'apps', 'web', 'node_modules', 'vite', 'bin', 'vite.js');

const children = [
  spawn(process.execPath, ['--watch', 'apps/backend/dist/server.js'], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
  }),
  spawn(process.execPath, [VITE_BIN, '--host', '127.0.0.1', '--port', '5173', '--strictPort'], {
    cwd: path.join(ROOT_DIR, 'apps', 'web'),
    stdio: 'inherit',
  }),
];

let exiting = false;

function shutdown(code = 0) {
  if (exiting) {
    return;
  }
  exiting = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill();
    }
  }
  process.exit(code);
}

for (const child of children) {
  child.on('exit', (code) => {
    shutdown(code ?? 0);
  });
}

process.once('SIGINT', () => shutdown(0));
process.once('SIGTERM', () => shutdown(0));
