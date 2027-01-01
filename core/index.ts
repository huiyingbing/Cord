// Builds the core API on top of a local SQLite database.

import type { CoreChange, CreateCore } from '../contracts/core.js'
import { createCoordinator } from './coordinator/coordinator.js'
import { backupBeforeUpgrade, createBackup } from './data/backup.js'
import { createExportAll } from './data/export.js'
import { createHistoryLookup } from './data/history.js'
import { createSearch } from './data/search.js'
import { createUsageApi } from './data/usage.js'
import { createWorkspaceLookup } from './db/workspace-lookup.js'
import { createRecordStore } from './db/workspace-record.js'
import { createConversationApi } from './db/conversations.js'
import { openDatabase, readSchemaVersion } from './db/database.js'
import { createSettingsApi } from './db/settings.js'
import { createUserStore } from './db/user.js'
import { createResultStore } from './db/work-results.js'
import { createWorkspaceStore } from './db/workspaces.js'
import { createMcpHandler } from './mcp/server.js'

export { listBackups } from './data/backup-format.js'
export { inspectBackup } from './data/inspect-backup.js'
export { restoreBackup } from './data/restore-backup.js'

export const createCore: CreateCore = (deps) => {
  const db = openDatabase(deps.dataDir, (db, version) => backupBeforeUpgrade(db, deps, version), deps)
  const listeners = new Set<(change: CoreChange) => void>()
  function notify(change: CoreChange) {
    for (const listener of listeners) {
      try {
        listener(change)
      } catch {}
    }
  }

  const usage = createUsageApi(db, deps, notify)
  const coordinator = createCoordinator(db, deps, notify)
  const user = createUserStore(db, deps, notify)
  const records = createRecordStore(db, deps, notify)
  const results = createResultStore(db, deps, notify, coordinator.updates)
  const workspaces = createWorkspaceStore(db, deps, notify, coordinator.discardDeletedSessions, coordinator.updates)
  return {
    ...createSettingsApi(db, deps, notify, coordinator.approvals),
    ...createConversationApi(db, deps, notify, coordinator.updates, coordinator.approvals),
    ...user.api,
    ...records.api,
    ...results.api,
    ...workspaces.api,
    ...coordinator.api,
    ...usage,
    createBackup: () => createBackup(db, deps),
    exportAll: createExportAll(db, deps, notify),
    search: createSearch(db),
    getOverviewReminder: coordinator.getOverviewReminder,
    handleMcp: createMcpHandler(deps.appVersion, {
      ...createWorkspaceLookup(db), ...createHistoryLookup(db),
      getRun: coordinator.getMcpRun, propose: workspaces.propose, remember: user.remember, addToRecord: records.add,
      setDueDate: workspaces.setDueDate,
      updateProgress: coordinator.updateProgress, updateSteps: coordinator.updateSteps, submitArtifact: results.submitArtifact,
      askUser: coordinator.askUser, sendQuestion: results.sendQuestion, handToAssistant: coordinator.handToAssistant
    }),
    schemaVersion: () => readSchemaVersion(db),
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    close() {
      listeners.clear()
      coordinator.close()
      if (db.open) db.close()
    }
  }
}
