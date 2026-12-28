import type Database from 'better-sqlite3'
import type { CoreApi, CoreChange, CoreDeps } from '../../contracts/core.js'
import type { EngineId } from '../../contracts/engine.js'
import type { UserMemory } from '../../contracts/workspace.js'
import { authorNames, recordDate } from '../data/signatures.js'
import { keepAdded } from './note-text.js'

type UserApi = Pick<CoreApi, 'getCustomInstructions' | 'setCustomInstructions' | 'getMemory' | 'setMemory'>

export function getCustomInstructions(db: Database.Database): string {
  return db.prepare('SELECT customInstructions FROM app_settings').pluck().get() as string
}

export function getMemory(db: Database.Database): UserMemory {
  return db.prepare<[], UserMemory>('SELECT text, updatedAt FROM user_memory').get()!
}

export function createUserStore(db: Database.Database, deps: CoreDeps, notify: (change: CoreChange) => void) {
  const api: UserApi = {
    getCustomInstructions: () => getCustomInstructions(db),
    setCustomInstructions(text) {
      db.prepare('UPDATE app_settings SET customInstructions = ? WHERE singleton = 1').run(text)
      notify({ entity: 'settings', id: null })
    },
    getMemory: () => getMemory(db),
    setMemory(text, base) {
      const saved = db.transaction(() => {
        const merged = keepAdded(text, base, getMemory(db).text)
        const updatedAt = deps.now()
        db.prepare('UPDATE user_memory SET text = ?, updatedAt = ? WHERE singleton = 1').run(merged, updatedAt)
        return { text: merged, updatedAt }
      }).immediate()
      notify({ entity: 'memory', id: null })
      return saved
    }
  }

  function remember(text: string, author: 'assistant' | EngineId) {
    const now = deps.now()
    const signature = deps.t('memory.signature', { who: authorNames[author], date: recordDate(now) })
    db.prepare(`
      UPDATE user_memory SET text = text || CASE WHEN text = '' THEN '' ELSE char(10) END || ?,
        updatedAt = ? WHERE singleton = 1
    `).run(text + signature, now)
    notify({ entity: 'memory', id: null })
  }

  return { api, remember }
}
