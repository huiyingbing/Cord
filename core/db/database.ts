// Opens the database and applies schema migrations in order.

import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { CORE_DB_FILENAME, type CoreDeps } from '../../contracts/core.js'
import { lookupSchema } from './schema-v21.js'
import { runOutputSchema } from './schema-v20.js'
import { finishApprovalMigration, itemApprovalAndRefsSchema } from './schema-v19.js'
import { deliverySchema } from './schema-v17.js'
import { finishRecordMigration } from './workspace-record.js'
import { migratePlanReplacements } from './plan-replacement.js'
import { planRecordSchema } from './schema-v15.js'
import { planSnapshotSchema } from './schema-v14.js'
import { workspaceRecordSchema } from './schema-v13.js'
import { finishRestore } from './restore.js'
import { conversationSchema } from './schema-v2.js'
import { workspaceSchema } from './schema-v3.js'
import { workItemStartSchema } from './schema-v4.js'
import { workItemSessionSchema } from './schema-v5.js'
import { handoffSchema } from './schema-v6.js'
import { messageFilesSchema } from './schema-v7.js'
import { backgroundSourceSchema } from './schema-v8.js'
import { assistantHandoffSchema } from './schema-v9.js'
import { reminderSchema } from './schema-v10.js'
import { usageSchema } from './schema-v11.js'
import { userSettingsSchema } from './schema-v12.js'

type Migration = string | ((db: Database.Database) => void)
export const migrations: readonly Migration[] = [
  '', conversationSchema, workspaceSchema, workItemStartSchema, workItemSessionSchema, handoffSchema, messageFilesSchema,
  backgroundSourceSchema, assistantHandoffSchema, reminderSchema, usageSchema, userSettingsSchema, workspaceRecordSchema,
  planSnapshotSchema, planRecordSchema, migratePlanReplacements, deliverySchema,
  `ALTER TABLE workspace ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
   UPDATE workspace SET position = seq;`,
  itemApprovalAndRefsSchema, runOutputSchema, lookupSchema,
  'ALTER TABLE run ADD COLUMN followUpPrompt TEXT;'
]

export function readSchemaVersion(db: Database.Database): number {
  return db.pragma('user_version', { simple: true }) as number
}

function checkVersion(db: Database.Database, latest: number): number {
  const version = readSchemaVersion(db)
  if (version > latest) throw new Error(`CORE_DB_VERSION_TOO_NEW (${version} > ${latest})`)
  return version
}

export function initializeDatabase(db: Database.Database, steps = migrations): void {
  const current = checkVersion(db, steps.length)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')

  const upgrade = db.transaction((version: number, step: Migration) => {
    if (checkVersion(db, steps.length) >= version) return
    if (typeof step === 'function') step(db)
    else if (step) db.exec(step)
    db.pragma(`user_version = ${version}`)
  })
  for (const [index, step] of steps.entries()) {
    if (index >= current) upgrade.immediate(index + 1, step)
  }
}

export function openDatabase(
  dataDir: string, beforeUpgrade?: (db: Database.Database, version: number) => void, deps?: Pick<CoreDeps, 't' | 'engineContext'>
): Database.Database {
  mkdirSync(dataDir, { recursive: true })
  finishRestore(dataDir)
  const file = join(dataDir, CORE_DB_FILENAME)
  if (existsSync(file + '-wal')) {
    const reader = new Database(file, { readonly: true })
    try {
      checkVersion(reader, migrations.length)
    } finally {
      reader.close()
    }
  }

  const db = new Database(file)
  try {
    const version = checkVersion(db, migrations.length)
    if (version > 0 && version < migrations.length) beforeUpgrade?.(db, version)
    initializeDatabase(db)
    if (deps) {
      finishApprovalMigration(db, deps.engineContext)
      finishRecordMigration(db, deps.t)
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
