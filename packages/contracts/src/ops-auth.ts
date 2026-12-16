import { z } from 'zod';
import { UtcMsSchema } from './common.js';
import { AuditVerifyResultSchema } from './events.js';

const HexSha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

export const BackupKindSchema = z.enum(['daily', 'manual', 'pre-migration']);
export type BackupKind = z.infer<typeof BackupKindSchema>;

export const BackupManifestSchema = z.object({
  backupId: z.string().min(1),
  kind: BackupKindSchema,
  schemaVersion: z.number().int().nonnegative(),
  createdAtUtc: UtcMsSchema,
  createdAtIso: z.string().min(1),
  dbFilename: z.string().min(1),
  dbByteSize: z.number().int().nonnegative(),
  dbSha256: HexSha256Schema,
  attachmentCount: z.number().int().nonnegative(),
  auditTipSeq: z.number().int().nonnegative(),
  auditTipHash: z.string().min(1),
  attachmentChecksums: z.record(z.string(), HexSha256Schema),
});
export type BackupManifest = z.infer<typeof BackupManifestSchema>;

export const BackupVerifyResultSchema = z.object({
  valid: z.boolean(),
  backupId: z.string().min(1),
  integrityCheck: z.string(),
  checksumMatch: z.boolean(),
  auditVerification: AuditVerifyResultSchema,
  missingAttachments: z.array(z.string()),
  mismatchedAttachments: z.array(z.string()),
  reason: z.string().nullable(),
});
export type BackupVerifyResult = z.infer<typeof BackupVerifyResultSchema>;

export const SqliteWalStatusSchema = z.object({
  journalMode: z.string(),
  walExists: z.boolean(),
  walByteSize: z.number().int().nonnegative(),
  shmExists: z.boolean(),
});
export type SqliteWalStatus = z.infer<typeof SqliteWalStatusSchema>;

export const BackupSummarySchema = z.object({
  backupRootConfigured: z.boolean(),
  totalBackups: z.number().int().nonnegative(),
  latestBackupId: z.string().nullable(),
  latestBackupUtcMs: UtcMsSchema.nullable(),
  latestBackupKind: BackupKindSchema.nullable(),
});
export type BackupSummary = z.infer<typeof BackupSummarySchema>;

export const SystemIntegrityResponseSchema = z.object({
  status: z.enum(['OK', 'DEGRADED', 'CRITICAL']),
  sqliteQuickCheck: z.string(),
  schemaVersion: z.number().int().nonnegative(),
  walStatus: SqliteWalStatusSchema,
  auditVerification: AuditVerifyResultSchema,
  backupSummary: BackupSummarySchema,
});
export type SystemIntegrityResponse = z.infer<typeof SystemIntegrityResponseSchema>;

export const SystemBackupsListResponseSchema = z.object({
  backups: z.array(BackupManifestSchema),
  retentionLimit: z.number().int().positive(),
});
export type SystemBackupsListResponse = z.infer<typeof SystemBackupsListResponseSchema>;

export const TriggerBackupRequestSchema = z.object({
  kind: z.enum(['manual', 'daily']).optional(),
  retentionLimit: z.number().int().min(1).max(100).optional(),
});
export type TriggerBackupRequest = z.infer<typeof TriggerBackupRequestSchema>;

export const TriggerBackupResponseSchema = z.object({
  backup: BackupManifestSchema,
  verification: BackupVerifyResultSchema,
  prunedBackupIds: z.array(z.string()),
});
export type TriggerBackupResponse = z.infer<typeof TriggerBackupResponseSchema>;

export const AuthPinRequestSchema = z
  .object({
    pin: z.string().min(1).max(256).optional(),
    passphrase: z.string().min(1).max(256).optional(),
  })
  .refine((value) => Boolean(value.pin || value.passphrase), {
    message: 'PIN or passphrase is required.',
  });
export type AuthPinRequest = z.infer<typeof AuthPinRequestSchema>;

export const AuthSessionResponseSchema = z.object({
  authenticated: z.boolean(),
  authRequired: z.boolean(),
  lanModeEnabled: z.boolean(),
  trustProxyTls: z.boolean(),
  allowInsecureLanHttp: z.boolean(),
  pinConfigured: z.boolean(),
  bindingAddress: z.string(),
  sessionId: z.string().nullable(),
  expiresUtcMs: UtcMsSchema.nullable(),
});
export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;
