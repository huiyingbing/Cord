import Database from 'better-sqlite3'
import { BACKUP_INVALID, BACKUP_TOO_NEW } from '../../contracts/backup.js'
import { initializeDatabase, migrations, readSchemaVersion } from './database.js'

function columns(db: Database.Database) {
  return db.prepare(`
    SELECT s.name || '.' || c.name FROM sqlite_schema s, pragma_table_xinfo(s.name) c
    WHERE s.type = 'table' AND s.name NOT LIKE 'sqlite_%'
  `).pluck().all() as string[]
}

function checkSchema(db: Database.Database, version: number) {
  const reference = new Database(':memory:')
  try {
    initializeDatabase(reference, migrations.slice(0, version))
    const actual = new Set(columns(db))
    for (const column of columns(reference)) {
      if (!actual.has(column)) throw new Error(BACKUP_INVALID)
    }
    for (const table of ['app_settings', 'user_memory']) {
      if (actual.has(table + '.singleton') && !db.prepare('SELECT 1 FROM ' + table + ' WHERE singleton = 1').get()) {
        throw new Error(BACKUP_INVALID)
      }
    }
  } finally {
    reference.close()
  }
}

export function checkDatabase(db: Database.Database, expected?: number) {
  const version = readSchemaVersion(db)
  if (version > migrations.length) throw new Error(BACKUP_TOO_NEW)
  if (version < 1 || (expected !== undefined && version !== expected) ||
      db.pragma('integrity_check', { simple: true }) !== 'ok' || db.pragma('foreign_key_check', { simple: true }) !== undefined) {
    throw new Error(BACKUP_INVALID)
  }
  checkSchema(db, version)
  return version
}
