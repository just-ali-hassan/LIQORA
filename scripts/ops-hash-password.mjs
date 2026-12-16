import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')),
  '..',
);
const AUTH_DIST_ENTRY = path.join(
  ROOT_DIR,
  'apps',
  'backend',
  'dist',
  'services',
  'auth-service.js',
);

function printUsage() {
  console.error(
    [
      'Usage: pnpm ops:hash-password [-- [--pin-mode]]',
      '',
      'Reads owner passphrase or PIN strictly from hidden stdin (never CLI flags/args).',
      '',
      'Options:',
      '  --pin-mode   Allow 6+ character Tailscale-gated PIN instead of 8+ character passphrase',
      '  -h, --help   Show help',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  let pinMode = false;
  let help = false;

  for (const arg of argv) {
    if (arg === '--') {
      continue;
    }
    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }
    if (arg === '--pin-mode') {
      pinMode = true;
      continue;
    }
    throw new Error(
      `Unsupported argument '${arg}'. Passwords/PINs must never be passed on the command line.`,
    );
  }

  return { pinMode, help };
}

function readHiddenLineTty(promptLabel) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stderr = process.stderr;
    stderr.write(promptLabel);

    const wasRaw = Boolean(stdin.isRaw);
    if (typeof stdin.setRawMode === 'function') {
      stdin.setRawMode(true);
    }
    stdin.resume();

    let value = '';
    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.removeListener('error', onError);
      if (typeof stdin.setRawMode === 'function') {
        stdin.setRawMode(wasRaw);
      }
      stdin.pause();
    };

    const onError = (err) => {
      cleanup();
      reject(err);
    };

    const onData = (chunk) => {
      const str = chunk.toString('utf8');
      for (const ch of str) {
        if (ch === '\u0003') {
          cleanup();
          stderr.write('\n');
          reject(new Error('Aborted by user.'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          cleanup();
          stderr.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
          continue;
        }
        value += ch;
      }
    };

    stdin.on('data', onData);
    stdin.on('error', onError);
  });
}

function readPipedStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const firstLine = raw.split(/\r?\n/, 1)[0] ?? '';
      resolve(firstLine);
    });
    process.stdin.on('error', reject);
  });
}

async function main() {
  const { pinMode, help } = parseArgs(process.argv.slice(2));
  if (help) {
    printUsage();
    return;
  }

  if (!fs.existsSync(AUTH_DIST_ENTRY)) {
    throw new Error(
      `Compiled @liqora/backend auth-service not found at ${AUTH_DIST_ENTRY}. Run 'pnpm build' first.`,
    );
  }

  const { hashPinScrypt } = await import(pathToFileURL(AUTH_DIST_ENTRY).href);

  let secret;
  if (process.stdin.isTTY) {
    const label = pinMode ? 'Tailscale PIN (hidden): ' : 'Owner passphrase (hidden): ';
    const first = await readHiddenLineTty(label);
    const confirm = await readHiddenLineTty('Confirm (hidden): ');
    if (first !== confirm) {
      throw new Error('Passphrase/PIN confirmation did not match.');
    }
    secret = first;
  } else {
    secret = await readPipedStdin();
  }

  const minLen = pinMode ? 6 : 8;
  if (secret.length < minLen || secret.length > 256) {
    throw new Error(
      `Credential must be between ${minLen} and 256 characters (got ${secret.length}).`,
    );
  }

  const encodedHash = hashPinScrypt(secret);
  process.stdout.write(`${encodedHash}\n`);

  if (process.stderr.isTTY) {
    process.stderr.write(
      'Set LIQORA_PIN_HASH in your backend .env (chmod 600) — never in VITE_*.\n',
    );
  }
}

main().catch((err) => {
  process.stderr.write(
    `ops:hash-password failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
