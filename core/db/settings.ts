import { isAbsolute } from 'node:path'
import type Database from 'better-sqlite3'
import { INITIAL_WORK_DEFAULTS, resolveWorkApproval, resolveWorkDefault, UserAvatar, WorkDefault, WorkDefaultPatch, WorkDefaults } from '../../contracts/conversation.js'
import type { CoreApi, CoreChange, CoreDeps } from '../../contracts/core.js'
import type { EngineContext } from '../../contracts/workspace.js'
import { EngineId } from '../../contracts/engine.js'

type SettingsApi = Pick<CoreApi, 'getSettings' | 'completeOnboarding' | 'setUserName' | 'setUserAvatar' | 'setWorkDefault'>

export interface ApprovalUpdates {
  waitingRunId(engine: EngineId): string | undefined
  committed(engine: EngineId, mode: string): void
}

export function getDefaultFolder(db: Database.Database): string | null {
  return db.prepare('SELECT defaultFolder FROM app_settings').pluck().get() as string | null
}

function savedDefaults(json: string): WorkDefaults {
  return WorkDefaults.parse({ ...INITIAL_WORK_DEFAULTS, ...JSON.parse(json) })
}

function readWorkDefaults(db: Database.Database) {
  const json = db.prepare('SELECT workDefaults FROM app_settings').pluck().get() as string
  return savedDefaults(json)
}

function resolveMode(saved: string | null, context?: EngineContext) {
  return resolveWorkApproval(saved, context?.approvalModes ?? [], context?.defaultApprovalMode ?? null)
}

export function currentApprovalMode(db: Database.Database, deps: CoreDeps, engine: EngineId, existing?: string) {
  const context = deps.engineContext().find(c => c.engine === engine)
  if (existing && (!context?.approvalModes.length || context.approvalModes.some(mode => mode.id === existing))) return existing
  return resolveMode(readWorkDefaults(db)[engine].approvalMode, context) ?? 'default'
}

export function getWorkModelContext(db: Database.Database, contexts: EngineContext[]) {
  const defaults = readWorkDefaults(db)
  const engines = contexts.map(context => {
    const choice = resolveWorkDefault(defaults[context.engine], context.models, context.defaultModel)
    defaults[context.engine] = { ...choice, approvalMode: resolveMode(choice.approvalMode, context) }
    return { ...context, defaultModel: choice.model }
  })
  return { defaults, engines }
}

export function workItemEffort(choice: WorkDefault, model: string) {
  return model === choice.model ? choice.effort : null
}

export function writeWorkDefault(
  db: Database.Database, deps: CoreDeps, approvals: ApprovalUpdates, engine: EngineId, patch: WorkDefaultPatch
) {
  const current = readWorkDefaults(db)[engine]
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) Object.assign(current, { [key]: value })
  }
  db.prepare('UPDATE app_settings SET workDefaults = json_set(workDefaults, ?, json(?)) WHERE singleton = 1')
    .run('$.' + engine, JSON.stringify(current))
  if (patch.approvalMode === undefined) return

  const mode = resolveMode(current.approvalMode, deps.engineContext().find(c => c.engine === engine)) ?? 'default'
  db.prepare('UPDATE work_item SET approvalMode = ? WHERE engine = ?').run(mode, engine)
  db.prepare(`
    UPDATE conversation SET config = json_set(config, '$.approvalMode', ?)
    WHERE kind = 'assistant' AND json_extract(config, '$.engine') = ?
  `).run(mode, engine)
  const waitingId = approvals.waitingRunId(engine)
  if (waitingId) db.prepare('UPDATE run SET approvalMode = ? WHERE id = ?').run(mode, waitingId)
  return mode
}

export function createSettingsApi(
  db: Database.Database, deps: CoreDeps, notify: (change: CoreChange) => void, approvals: ApprovalUpdates
): SettingsApi {
  type Row = { defaultFolder: string | null; userName: string; avatar: string | null; workDefaults: string }
  function getSettings() {
    const { defaultFolder, userName, avatar, workDefaults } = db.prepare<[], Row>(
      'SELECT defaultFolder, userName, avatar, workDefaults FROM app_settings'
    ).get()!
    return { onboardingDone: defaultFolder !== null, defaultFolder, userName, avatar, workDefaults: savedDefaults(workDefaults) }
  }
  const patchDefault = db.transaction((engine: EngineId, patch: WorkDefaultPatch) =>
    writeWorkDefault(db, deps, approvals, engine, patch))
  function changed() {
    notify({ entity: 'settings', id: null })
    return getSettings()
  }
  return {
    getSettings,
    completeOnboarding(defaultFolder) {
      if (!isAbsolute(defaultFolder)) throw new Error('CORE_FOLDER_NOT_ABSOLUTE')
      db.prepare('UPDATE app_settings SET defaultFolder = ? WHERE singleton = 1').run(defaultFolder)
      return changed()
    },
    setUserName(name) {
      db.prepare('UPDATE app_settings SET userName = ? WHERE singleton = 1').run(name.trim())
      return changed()
    },
    setUserAvatar(avatar) {
      db.prepare('UPDATE app_settings SET avatar = ? WHERE singleton = 1').run(UserAvatar.nullable().parse(avatar))
      return changed()
    },
    setWorkDefault(engine, value) {
      const mode = patchDefault.immediate(EngineId.parse(engine), WorkDefaultPatch.parse(value))
      if (mode === undefined) return changed()
      approvals.committed(engine, mode)
      return getSettings()
    }
  }
}
