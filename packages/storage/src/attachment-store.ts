import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ulid } from 'ulid';
import { MAX_JOURNAL_ATTACHMENT_BYTES, type JournalAttachmentMime } from '@liqora/contracts';

const PNG_MAGIC_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const STRICT_ATTACHMENT_REL_PATH_REGEX =
  /^attachments\/(\d{4})\/(\d{2})\/([0-9A-HJKMNP-TV-Z]{26})\.(png|webp)$/;

export type AttachmentStoreErrorCode =
  | 'INVALID_ATTACHMENT_TYPE'
  | 'ATTACHMENT_TOO_LARGE'
  | 'ATTACHMENT_EMPTY'
  | 'PATH_TRAVERSAL_BLOCKED'
  | 'NOT_FOUND';

export class AttachmentStoreError extends Error {
  readonly code: AttachmentStoreErrorCode;

  constructor(code: AttachmentStoreErrorCode, message: string) {
    super(message);
    this.name = 'AttachmentStoreError';
    this.code = code;
  }
}

export interface DetectedImageSignature {
  readonly mimeType: JournalAttachmentMime;
  readonly extension: 'png' | 'webp';
}

export interface StoredAttachmentFile {
  readonly id: string;
  readonly relPath: string;
  readonly absolutePath: string;
  readonly mimeType: JournalAttachmentMime;
  readonly byteSize: number;
  readonly sha256: string;
}

export interface AttachmentStoreOptions {
  readonly attachmentsRootDir: string;
  readonly maxBytes?: number;
}

/**
 * Verifies exact binary magic bytes strictly for PNG and WebP images (`AUTHENTICATION_AND_SECURITY.md §10`).
 * Rejects spoofed MIME headers, SVG/HTML/JS text, executables, and unsupported image formats.
 */
export function detectValidatedImageSignature(
  buffer: Buffer,
  claimedMimeType?: string,
): DetectedImageSignature {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    throw new AttachmentStoreError('ATTACHMENT_EMPTY', 'Attachment buffer must not be empty.');
  }

  let detected: DetectedImageSignature | null = null;

  if (buffer.byteLength >= PNG_MAGIC_BYTES.byteLength) {
    if (buffer.subarray(0, PNG_MAGIC_BYTES.byteLength).equals(PNG_MAGIC_BYTES)) {
      detected = { mimeType: 'image/png', extension: 'png' };
    }
  }

  if (
    detected === null &&
    buffer.byteLength >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    detected = { mimeType: 'image/webp', extension: 'webp' };
  }

  if (detected === null) {
    throw new AttachmentStoreError(
      'INVALID_ATTACHMENT_TYPE',
      'Only valid PNG or WebP images (verified by magic bytes) are permitted.',
    );
  }

  if (claimedMimeType !== undefined) {
    const normalizedClaim = claimedMimeType.trim().toLowerCase();
    if (normalizedClaim.length > 0 && normalizedClaim !== detected.mimeType) {
      throw new AttachmentStoreError(
        'INVALID_ATTACHMENT_TYPE',
        `Spoofed or mismatched MIME type: claimed '${claimedMimeType}' but magic bytes indicate '${detected.mimeType}'.`,
      );
    }
  }

  return detected;
}

function assertContainedPath(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const relative = path.relative(resolvedRoot, resolvedTarget);

  if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new AttachmentStoreError(
      'PATH_TRAVERSAL_BLOCKED',
      'Attachment path escapes configured storage root.',
    );
  }

  if (fs.existsSync(resolvedRoot) && fs.existsSync(resolvedTarget)) {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realTarget = fs.realpathSync(resolvedTarget);
    const realRel = path.relative(realRoot, realTarget);
    if (realRel.length === 0 || realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new AttachmentStoreError(
        'PATH_TRAVERSAL_BLOCKED',
        'Attachment symlink target escapes configured storage root.',
      );
    }
  }

  return resolvedTarget;
}

/**
 * Hardened disk-backed attachment store (`DATABASE.md §2, §6.6`, `AUTHENTICATION_AND_SECURITY.md §10`).
 * Never stores raw binary payloads in SQLite; enforces ULID-only filenames, PNG/WebP magic-byte
 * checks, 10 MB size cap, canonical `path.resolve` containment, and atomic writes/cleanup.
 */
export class AttachmentStore {
  readonly #attachmentsRoot: string;
  readonly #maxBytes: number;

  constructor(options: AttachmentStoreOptions) {
    const trimmed = options.attachmentsRootDir.trim();
    if (trimmed.length === 0) {
      throw new Error('AttachmentStore requires a non-empty attachmentsRootDir.');
    }
    this.#attachmentsRoot = path.resolve(trimmed);
    const cap = options.maxBytes ?? MAX_JOURNAL_ATTACHMENT_BYTES;
    if (!Number.isInteger(cap) || cap <= 0 || cap > MAX_JOURNAL_ATTACHMENT_BYTES) {
      throw new Error(
        `AttachmentStore maxBytes must be between 1 and ${MAX_JOURNAL_ATTACHMENT_BYTES}.`,
      );
    }
    this.#maxBytes = cap;
  }

  get rootDir(): string {
    return this.#attachmentsRoot;
  }

  get maxBytes(): number {
    return this.#maxBytes;
  }

  /**
   * Resolves a persisted `relPath` strictly inside `attachmentsRootDir` after regex & traversal checks.
   */
  resolveSafePath(relPath: string): string {
    if (relPath.includes('\0') || relPath.includes('\\') || relPath.includes('..')) {
      throw new AttachmentStoreError(
        'PATH_TRAVERSAL_BLOCKED',
        'Invalid attachment relative path characters.',
      );
    }

    const match = STRICT_ATTACHMENT_REL_PATH_REGEX.exec(relPath);
    if (!match) {
      throw new AttachmentStoreError(
        'PATH_TRAVERSAL_BLOCKED',
        'Attachment path must strictly match attachments/YYYY/MM/<ULID>.(png|webp).',
      );
    }

    const subPath = relPath.slice('attachments/'.length);
    const candidate = path.resolve(this.#attachmentsRoot, subPath);
    return assertContainedPath(this.#attachmentsRoot, candidate);
  }

  /**
   * Validates magic bytes + size cap and atomically persists the image under
   * `<attachmentsRoot>/YYYY/MM/<ULID>.(png|webp)`.
   */
  writeValidatedImage(
    buffer: Buffer,
    options: { claimedMimeType?: string; createdUtcMs: number; id?: string },
  ): StoredAttachmentFile {
    if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
      throw new AttachmentStoreError('ATTACHMENT_EMPTY', 'Attachment buffer must not be empty.');
    }
    if (buffer.byteLength > this.#maxBytes) {
      throw new AttachmentStoreError(
        'ATTACHMENT_TOO_LARGE',
        `Attachment size ${buffer.byteLength} bytes exceeds ${this.#maxBytes} byte limit.`,
      );
    }

    const signature = detectValidatedImageSignature(buffer, options.claimedMimeType);
    const id = options.id ?? ulid(options.createdUtcMs);
    const iso = new Date(options.createdUtcMs).toISOString();
    const year = iso.slice(0, 4);
    const month = iso.slice(5, 7);
    const relPath = `attachments/${year}/${month}/${id}.${signature.extension}`;
    const targetPath = this.resolveSafePath(relPath);
    const targetDir = path.dirname(targetPath);

    fs.mkdirSync(targetDir, { recursive: true });
    assertContainedPath(this.#attachmentsRoot, targetPath);

    const tmpPath = path.join(targetDir, `.tmp-${id}-${crypto.randomUUID()}`);
    try {
      fs.writeFileSync(tmpPath, buffer, { flag: 'wx' });
      fs.renameSync(tmpPath, targetPath);
    } catch (error) {
      if (fs.existsSync(tmpPath)) {
        fs.rmSync(tmpPath, { force: true });
      }
      throw error;
    }

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

    return {
      id,
      relPath,
      absolutePath: targetPath,
      mimeType: signature.mimeType,
      byteSize: buffer.byteLength,
      sha256,
    };
  }

  readFile(relPath: string): Buffer {
    const safePath = this.resolveSafePath(relPath);
    if (!fs.existsSync(safePath)) {
      throw new AttachmentStoreError('NOT_FOUND', `Attachment file missing on disk: ${relPath}`);
    }
    return fs.readFileSync(safePath);
  }

  deleteFile(relPath: string): boolean {
    const safePath = this.resolveSafePath(relPath);
    if (!fs.existsSync(safePath)) {
      return false;
    }
    fs.unlinkSync(safePath);
    return true;
  }
}
