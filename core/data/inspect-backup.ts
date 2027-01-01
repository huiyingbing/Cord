import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { BACKUP_INVALID, BACKUP_TOO_NEW, type CoreBackups } from '../../contracts/backup.js'
import { CORE_DB_FILENAME } from '../../contracts/core.js'
import { checkDatabase } from '../db/backup-check.js'
import { initializeDatabase, migrations } from '../db/database.js'
import { copyRegularFile } from './artifact-file.js'
import { registeredArtifacts } from './backup.js'
import { fileDigest, readManifest, type Manifest } from './backup-format.js'

async function verifyFile(root: string, expected: Manifest['database'] | Manifest['artifacts'][number], target?: string) {
  const source = join(root, expected.path)
  if (target && !await copyRegularFile(source, target)) throw new Error(BACKUP_INVALID)
  const digest = await fileDigest(target ?? source)
  if (digest.size !== expected.size || digest.sha256 !== expected.sha256) throw new Error(BACKUP_INVALID)
}

function matchArtifacts(db: Database.Database, manifest: Manifest) {
  if (manifest.kind !== 'manual') return []
  const rows = manifest.schemaVersion < 6 ? [] : registeredArtifacts(db)
  const copies: (typeof rows[number] & { source: string })[] = []
  let missing = 0
  for (const row of rows) {
    const file = manifest.artifacts[copies.length]
    if (file?.id === row.id) {
      copies.push({ ...row, source: file.path })
    } else {
      if (row.name !== manifest.missing[missing]) throw new Error(BACKUP_INVALID)
      missing++
    }
  }
  if (missing !== manifest.missing.length || copies.length !== manifest.files) throw new Error(BACKUP_INVALID)
  return copies
}

export async function verifyBackup(path: string, scratch: string, restoring: boolean) {
  try {
    const { manifest, info } = readManifest(path)
    const root = realpathSync.native(info.path)
    if (readdirSync(root, { withFileTypes: true }).some(entry => !entry.isFile())) throw new Error(BACKUP_INVALID)
    for (const suffix of ['-wal', '-journal']) {
      if (statSync(join(root, CORE_DB_FILENAME + suffix), { throwIfNoEntry: false })?.size) throw new Error(BACKUP_INVALID)
    }
    const directory = realpathSync.native(scratch)
    const staged = join(directory, 'database')
    mkdirSync(staged)
    const file = join(staged, CORE_DB_FILENAME)
    await verifyFile(root, manifest.database, file)
    const db = new Database(file, { fileMustExist: true })
    let copies
    try {
      const version = checkDatabase(db, manifest.schemaVersion)
      if (restoring && version < migrations.length) {
        initializeDatabase(db)
        checkDatabase(db, migrations.length)
      }
      if (restoring) db.exec("UPDATE engine_session SET reads = '[]' WHERE reads <> '[]'")
      copies = matchArtifacts(db, manifest)
    } finally {
      db.close()
    }
    for (const artifact of manifest.artifacts) {
      await verifyFile(root, artifact, restoring ? join(directory, artifact.path) : undefined)
    }
    return { info, staged, copies, root }
  } catch (error) {
    if (error instanceof Error && error.message === BACKUP_TOO_NEW) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'SQLITE_FULL') throw error
    throw new Error(BACKUP_INVALID, { cause: error })
  }
}

export const inspectBackup: CoreBackups['inspectBackup'] = async path => {
  const scratch = mkdtempSync(join(tmpdir(), 'cord-inspect-'))
  try {
    return (await verifyBackup(path, scratch, false)).info
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
