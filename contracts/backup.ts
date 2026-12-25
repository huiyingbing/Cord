import { z } from 'zod'

export const BACKUPS_DIRNAME = 'backups'

export const BackupInfo = z.object({
  path: z.string().min(1),
  createdAt: z.number(),
  appVersion: z.string().min(1),
  schemaVersion: z.number().int().positive(),
  kind: z.enum(['manual', 'upgrade', 'before_restore']),
  files: z.number().int().nonnegative(),
  missing: z.array(z.string().min(1))
})
export type BackupInfo = z.infer<typeof BackupInfo>

export const RestoreResult = z.object({
  backup: BackupInfo,
  savedCopy: z.string().min(1).nullable(),
  filesRestored: z.number().int().nonnegative(),
  filesKept: z.number().int().nonnegative(),
  filesFailed: z.array(z.string().min(1))
})
export type RestoreResult = z.infer<typeof RestoreResult>

export const BACKUP_INVALID = 'CORE_BACKUP_INVALID'
export const BACKUP_TOO_NEW = 'CORE_BACKUP_TOO_NEW'

export interface CoreBackups {
  listBackups(dataDir: string): BackupInfo[]
  inspectBackup(path: string): Promise<BackupInfo>
  restoreBackup(input: { dataDir: string; path: string; now: number; appVersion: string }): Promise<RestoreResult>
}
