import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.tmp',
  '.obsidian',
  'backups',
  'attachments',
]);

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.html',
  '.css',
  '.env',
  '.yaml',
  '.yml',
]);

const FRONTEND_FORBIDDEN_VITE_PATTERN =
  /\bVITE_[A-Z0-9_]*(KEY|SECRET|TOKEN|PIN|HASH|PASSWORD|PRIVATE)[A-Z0-9_]*\b/;

const SECRET_VALUE_PATTERNS = [
  { name: 'Google/Gemini API key', regex: /\bAIza[0-9A-Za-z_-]{35,}\b/ },
  { name: 'Telegram Bot token', regex: /\b\d{8,10}:[A-Za-z0-9_-]{35,}\b/ },
  { name: 'Bearer/OpenAI-style sk token', regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: 'PEM Private Key', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

const FRONTEND_DIST_LIVE_FLAG_PATTERN = /LIVE_TRADING_ENABLED\s*[:=]\s*['"]?true['"]?/i;

function walkFiles(dirPath, collected = []) {
  if (!fs.existsSync(dirPath)) {
    return collected;
  }
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, collected);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (TEXT_EXTENSIONS.has(ext) || entry.name.startsWith('.env')) {
        collected.push(fullPath);
      }
    }
  }
  return collected;
}

function checkGitIgnoreHygiene(failures) {
  const gitignorePath = path.join(ROOT_DIR, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    failures.push('Missing .gitignore at repository root.');
    return;
  }
  const gitignoreContent = fs.readFileSync(gitignorePath, 'utf8');
  const requiredEntries = ['.env.*', '.mcp.json', '.tmp/', '*.db'];
  for (const entry of requiredEntries) {
    if (!gitignoreContent.includes(entry)) {
      failures.push(`.gitignore is missing required entry: ${entry}`);
    }
  }

  for (const sensitiveFile of ['.env.local', '.mcp.json']) {
    try {
      const tracked = execFileSync('git', ['ls-files', '--error-unmatch', sensitiveFile], {
        cwd: ROOT_DIR,
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf8',
      }).trim();
      if (tracked.length > 0) {
        failures.push(`${sensitiveFile} is tracked by Git and must be untracked immediately.`);
      }
    } catch {
      // Expected: non-zero exit when file is not tracked by Git.
    }
  }
}

function scanFrontendScope(dirRel, isDist, failures) {
  const targetDir = path.join(ROOT_DIR, dirRel);
  if (!fs.existsSync(targetDir)) {
    return 0;
  }
  const files = walkFiles(targetDir);
  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    const relPath = path.relative(ROOT_DIR, filePath);

    if (FRONTEND_FORBIDDEN_VITE_PATTERN.test(content)) {
      failures.push(`Forbidden VITE_* secret reference in ${relPath}`);
    }
    if (isDist && FRONTEND_DIST_LIVE_FLAG_PATTERN.test(content)) {
      failures.push(`Forbidden LIVE_TRADING_ENABLED=true literal in ${relPath}`);
    }
    for (const pattern of SECRET_VALUE_PATTERNS) {
      if (pattern.regex.test(content)) {
        failures.push(`Potential ${pattern.name} found in ${relPath}`);
      }
    }
  }
  return files.length;
}

function scanWorkspaceSources(failures) {
  const files = walkFiles(ROOT_DIR);
  let scanned = 0;
  for (const filePath of files) {
    const relPath = path.relative(ROOT_DIR, filePath).replaceAll('\\', '/');
    if (
      relPath === '.env.example' ||
      relPath.startsWith('docs/') ||
      relPath === 'scripts/scan-secrets.mjs'
    ) {
      continue;
    }
    scanned += 1;
    const content = fs.readFileSync(filePath, 'utf8');
    for (const pattern of SECRET_VALUE_PATTERNS) {
      if (pattern.regex.test(content)) {
        failures.push(`Potential ${pattern.name} found in ${relPath}`);
      }
    }
  }
  return scanned;
}

function main() {
  const failures = [];
  checkGitIgnoreHygiene(failures);
  const webSrcCount = scanFrontendScope('apps/web/src', false, failures);
  const webDistCount = scanFrontendScope('apps/web/dist', true, failures);
  const workspaceCount = scanWorkspaceSources(failures);

  if (failures.length > 0) {
    console.error('scan:secrets FAILED:');
    for (const failure of failures) {
      console.error(`  - ${failure}`);
    }
    process.exit(1);
  }

  console.log(
    `scan:secrets OK (workspace=${workspaceCount} files, webSrc=${webSrcCount}, webDist=${webDistCount})`,
  );
}

main();
