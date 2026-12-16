import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyReply, FastifyRequest } from 'fastify';

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const NO_CACHE_BASENAMES = new Set([
  'index.html',
  'sw.js',
  'registerSW.js',
  'manifest.webmanifest',
]);

export function resolveDefaultWebDistDir(): string | undefined {
  const envDir = process.env['LIQORA_WEB_DIST_DIR']?.trim();
  if (envDir && envDir.length > 0) {
    const resolved = path.resolve(envDir);
    if (fs.existsSync(path.join(resolved, 'index.html'))) {
      return resolved;
    }
    return undefined;
  }

  const candidates = [
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../web/dist'),
    path.resolve(process.cwd(), 'apps/web/dist'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  return undefined;
}

function resolveContainedStaticFile(rootDir: string, urlPath: string): string | null {
  if (urlPath.includes('\0')) {
    return null;
  }
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
    return null;
  }

  const trimmed = decodedPath.replace(/^\/+/, '');
  const relativeTarget = trimmed.length === 0 ? 'index.html' : trimmed;
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, relativeTarget);
  const rel = path.relative(resolvedRoot, resolvedTarget);

  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }

  if (!fs.existsSync(resolvedTarget)) {
    return null;
  }

  const realRoot = fs.realpathSync(resolvedRoot);
  const realTarget = fs.realpathSync(resolvedTarget);
  const realRel = path.relative(realRoot, realTarget);
  if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
    return null;
  }

  const stat = fs.statSync(realTarget);
  if (stat.isDirectory()) {
    const nestedIndex = path.join(realTarget, 'index.html');
    if (fs.existsSync(nestedIndex) && fs.statSync(nestedIndex).isFile()) {
      return nestedIndex;
    }
    return null;
  }

  return stat.isFile() ? realTarget : null;
}

function resolveCacheControl(relPath: string): string {
  const normalized = relPath.replaceAll('\\', '/');
  const baseName = path.posix.basename(normalized);
  if (NO_CACHE_BASENAMES.has(baseName)) {
    return 'no-cache';
  }
  if (normalized.startsWith('assets/')) {
    return 'public, max-age=31536000, immutable';
  }
  return 'public, max-age=3600';
}

export function tryServeStaticWeb(
  webDistDir: string | undefined,
  request: FastifyRequest,
  reply: FastifyReply,
): boolean {
  if (!webDistDir) {
    return false;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return false;
  }

  const urlPath = request.url.split('?')[0] ?? request.url;
  if (
    urlPath.startsWith('/api/') ||
    urlPath === '/api' ||
    urlPath === '/ws' ||
    urlPath.startsWith('/ws/')
  ) {
    return false;
  }

  let filePath = resolveContainedStaticFile(webDistDir, urlPath);
  if (!filePath) {
    const hasExtension = path.posix.extname(urlPath).length > 0;
    if (hasExtension) {
      return false;
    }
    filePath = resolveContainedStaticFile(webDistDir, '/index.html');
    if (!filePath) {
      return false;
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const relPath = path.relative(path.resolve(webDistDir), filePath);

  reply.header('Content-Type', contentType);
  reply.header('Cache-Control', resolveCacheControl(relPath));

  if (request.method === 'HEAD') {
    void reply.code(200).send();
    return true;
  }

  const body = fs.readFileSync(filePath);
  void reply.code(200).send(body);
  return true;
}
