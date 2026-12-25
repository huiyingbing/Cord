import type Database from 'better-sqlite3'
import type { CoreDeps } from '../../contracts/core.js'
import type { EngineId } from '../../contracts/engine.js'

export const itemApprovalAndRefsSchema = `
  ALTER TABLE message ADD COLUMN refs TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE work_item ADD COLUMN approvalMode TEXT;
  UPDATE work_item SET approvalMode = NULLIF(json_extract(c.config, '$.approvalMode'), 'default')
    FROM conversation c WHERE c.workItemId = work_item.id;
  UPDATE conversation SET config = '{}' WHERE workItemId IS NOT NULL;
`

export function finishApprovalMigration(db: Database.Database, engineContext: CoreDeps['engineContext']) {
  db.transaction(() => {
    const pending = db.prepare<[], { engine: EngineId }>(
      'SELECT DISTINCT engine FROM work_item WHERE approvalMode IS NULL'
    ).all()
    if (!pending.length) return
    const contexts = engineContext()
    const fill = db.prepare('UPDATE work_item SET approvalMode = ? WHERE engine = ? AND approvalMode IS NULL')
    for (const { engine } of pending) {
      const mode = contexts.find(context => context.engine === engine)?.defaultApprovalMode ?? 'default'
      fill.run(mode, engine)
    }
  }).immediate()
}
