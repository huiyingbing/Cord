// Restores a backup after verifying it, keeping a copy of the current data.

import {
  constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import Database from 'better-sqlite3'
import { type CoreBackups, type RestoreResult } from '../../contracts/backup.js'
import { CORE_DB_FILENAME } from '../../contracts/core.js'
import { checkDatabase } from '../db/backup-check.js'
import { finishRestore, installDatabase, sidecars } from '../db/restore.js'
import { publishBackup, publishDirectory, stageBackup } from './backup-format.js'
import { verifyBackup } from './inspect-backup.js'

type RestoreInput = Parameters<CoreBackups['restoreBackup']>[0]
type Verified = Awaited<ReturnType<typeof verifyBackup>>

function saveCurrent({ dataDir, now, appVersion }: RestoreInput) {
  const live = join(dataDir, CORE_DB_FILENAME)
  const present = ['', ...sidecars].filter(suffix => {
    const stat = lstatSync(live + suffix, { throwIfNoEntry: false })
    if (stat && !stat.isFile()) throw new Error('CORE_RESTORE_CONFLICT')
    return !!stat
  })
  if (!present.length) return null
  const staged = stageBackup(dataDir)
  const copy = join(staged, CORE_DB_FILENAME)
  try {
    for (const suffix of present) {
      if (suffix !== '-shm') copyFileSync(live + suffix, copy + suffix)
    }
    let schemaVersion
    try {
      const db = new Database(copy, { fileMustExist: true })
      try {
        schemaVersion = checkDatabase(db)
        db.pragma('wal_checkpoint(TRUNCATE)')
      } finally {
        db.close()
      }
    } catch {
      for (const suffix of ['', ...sidecars]) rmSync(copy + suffix, { force: true })
      for (const suffix of present) copyFileSync(live + suffix, copy + suffix)
      return publishDirectory(staged, 'damaged-' + now)
    }
    return publishBackup(staged, { kind: 'before_restore', createdAt: now, appVersion, schemaVersion }).path
  } catch (error) {
    rmSync(staged, { recursive: true, force: true })
    throw error
  }
}

function inside(folder: string, file: string) {
  const path = relative(folder, file)
  return path !== '' && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}

function resolvedLocation(path: string): string {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync.native(path)
  return join(resolvedLocation(dirname(path)), basename(path))
}

function putBack(source: string, path: string, folder: string, backup: string) {
  if (!isAbsolute(folder) || resolve(path) !== path) throw new Error('CORE_ARTIFACT_OUTSIDE')
  const root = resolvedLocation(folder)
  const target = resolvedLocation(path)
  if (!inside(root, path) || !inside(root, target) || inside(backup, target)) throw new Error('CORE_ARTIFACT_OUTSIDE')
  if (statSync(path, { throwIfNoEntry: false })?.isFile()) return 'filesKept'
  const parent = dirname(path)
  mkdirSync(parent, { recursive: true })
  if (realpathSync.native(parent) !== dirname(target)) throw new Error('CORE_ARTIFACT_OUTSIDE')
  copyFileSync(source, path, constants.COPYFILE_EXCL)
  return 'filesRestored'
}

function restoreFiles(scratch: string, { copies, root }: Verified) {
  const result: Pick<RestoreResult, 'filesRestored' | 'filesKept' | 'filesFailed'> = {
    filesRestored: 0, filesKept: 0, filesFailed: []
  }
  for (const copy of copies) {
    try {
      const count = putBack(join(scratch, copy.source), copy.path, copy.folder, root)
      result[count]++
    } catch {
      result.filesFailed.push(copy.name)
    }
  }
  return result
}

export const restoreBackup: CoreBackups['restoreBackup'] = async input => {
  const { dataDir, path } = input
  mkdirSync(dataDir, { recursive: true })
  const scratch = mkdtempSync(join(dataDir, '.cord-restore-'))
  try {
    const verified = await verifyBackup(path, scratch, true)
    finishRestore(dataDir)
    const savedCopy = saveCurrent(input)
    installDatabase(dataDir, verified.staged)
    return { backup: verified.info, savedCopy, ...restoreFiles(scratch, verified) }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
