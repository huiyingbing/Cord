import { BACKUP_INVALID, BACKUP_TOO_NEW } from '../../../../contracts/backup.js'
import type { TextKey } from '../i18n/index.js'

const KNOWN: [RegExp, TextKey][] = [
  [new RegExp(BACKUP_INVALID), 'data.backup.invalid'],
  [new RegExp(BACKUP_TOO_NEW), 'data.backup.tooNew'],
  [/CORE_CONVERSATION_BUSY/, 'fail.busy'],
  [/CORE_(RUN_NOT_ACTIVE|APPROVAL_NOT_PENDING)/, 'fail.runOver'],
  [/CORE_RUN_NOT_RETRYABLE/, 'fail.notRetryable'],
  [/CORE_ENGINE_STOP_FAILED/, 'fail.stop'],
  [/CORE_PLAN_ALREADY_APPLIED/, 'fail.planApplied'],
  [/CORE_PLAN_EXPIRED/, 'fail.planExpired'],
  [/CORE_NAME_TAKEN/, 'fail.nameTaken'],
  [/CORE_(DEPENDENCY_CYCLE|INVALID_DEPENDENCY)/, 'fail.dependency'],
  [/CORE_START_AFTER_DUE/, 'fail.dates'],
  [/CORE_PLAN_INCOMPLETE/, 'fail.incomplete'],
  [/UPDATE_NOT_FOUND/, 'fail.updateNotFound'],
  [/UPDATE_UNREADABLE/, 'fail.updateUnreadable'],
  [/UPDATE_(NO_PACKAGE|OPEN_FAILED)/, 'fail.updatePackage'],
  [/FILE_OPEN_FAILED/, 'fail.openFile'],
  [/REF_NOT_IN_FOLDER/, 'fail.refFolder'],
  [/CORE_[A-Z_]*NOT_FOUND|artifact not found|work item not found/, 'fail.gone'],
  [/\b(ENOSPC|EDQUOT)\b|database or disk is full/, 'fail.diskFull'],
  [/\b(EACCES|EPERM|EROFS)\b|readonly database/, 'fail.permission'],
  [/\b(ENOENT|ENOTDIR)\b|CORE_FOLDER_NOT_ABSOLUTE/, 'fail.missing']
]

export function failKey(error: unknown): TextKey {
  const text = error instanceof Error ? error.message : String(error)
  return KNOWN.find(([pattern]) => pattern.test(text))?.[1] ?? 'fail.other'
}

export function explain(t: (key: TextKey) => string, error: unknown): string {
  const key = failKey(error)
  if (key === 'fail.other') console.error(error)
  return t(key)
}
