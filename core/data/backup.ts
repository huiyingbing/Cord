import { realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { z } from 'zod'
import { CORE_DB_FILENAME, type CoreDeps } from '../../contracts/core.js'
import { Artifact } from '../../contracts/workspace.js'
import { readSchemaVersion } from '../db/database.js'
import { copyRegularFile } from './artifact-file.js'
import { fileDigest, publishBackup, stageBackup, type ArtifactCopy } from './backup-format.js'

export function backupBeforeUpgrade(db: Database.Database, deps: CoreDeps, schemaVersion: number) {
  const staged = stageBackup(deps.dataDir)
  try {
    db.prepare('VACUUM INTO ?').run(join(staged, CORE_DB_FILENAME))
    publishBackup(staged, { kind: 'upgrade', schemaVersion, createdAt: deps.now(), appVersion: deps.appVersion })
  } catch (error) {
    rmSync(staged, { recursive: true, force: true })
    throw error
  }
}

const registered = Artifact.pick({ id: true, name: true, path: true }).extend({ folder: z.string().min(1) })

export function registeredArtifacts(db: Database.Database) {
  return registered.array().parse(db.prepare(`
    SELECT a.id, a.name, a.path, w.folder FROM artifact a
    JOIN work_item i ON a.workItemId = i.id
    JOIN workspace w ON i.workspaceId = w.id
    ORDER BY a.seq
  `).all())
}

async function onlineSnapshot(source: string, target: string) {
  const reader = new Database(source, { readonly: true })
  try {
    reader.exec('BEGIN')
    const schemaVersion = readSchemaVersion(reader)
    const rows = registeredArtifacts(reader)
    await reader.backup(target)
    return { schemaVersion, rows }
  } finally {
    reader.close()
  }
}

export async function createBackup(db: Database.Database, deps: CoreDeps) {
  const createdAt = deps.now()
  const staged = stageBackup(deps.dataDir)
  try {
    const directory = realpathSync.native(staged)
    const file = join(directory, CORE_DB_FILENAME)
    const { schemaVersion, rows } = await onlineSnapshot(db.name, file)
    const checksum = await fileDigest(file)
    const artifacts: ArtifactCopy[] = []
    const missing: string[] = []
    for (const row of rows) {
      const path = 'artifact-' + (artifacts.length + 1)
      const target = join(directory, path)
      if (await copyRegularFile(row.path, target)) {
        artifacts.push({ id: row.id, path, ...await fileDigest(target) })
      } else {
        missing.push(row.name)
      }
    }
    return publishBackup(staged, { kind: 'manual', createdAt, schemaVersion, appVersion: deps.appVersion },
      artifacts, missing, checksum)
  } catch (error) {
    rmSync(staged, { recursive: true, force: true })
    throw error
  }
}
