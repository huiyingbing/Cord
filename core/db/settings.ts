import { isAbsolute } from 'node:path'
import type Database from 'better-sqlite3'
import { INITIAL_WORK_DEFAULTS, resolveWorkApproval, resolveWorkDefault, UserAvatar, WorkDefault, WorkDefaultPatch, WorkDefaults } from '../../contracts/conversation.js'
import type { CoreApi, CoreChange } from '../../contracts/core.js'
import type { EngineContext } from '../../contracts/workspace.js'
import { EngineId } from '../../contracts/engine.js'

type SettingsApi = Pick<CoreApi, 'getSettings' | 'completeOnboarding' | 'setUserName' | 'setUserAvatar' | 'setWorkDefault'>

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

export function getWorkModelContext(db: Database.Database, contexts: EngineContext[]) {
  const defaults = readWorkDefaults(db)
  const engines = contexts.map(context => {
    const choice = resolveWorkDefault(defaults[context.engine], context.models, context.defaultModel)
    defaults[context.engine] = {
      ...choice, approvalMode: resolveWorkApproval(choice.approvalMode, context.approvalModes, context.defaultApprovalMode)
    }
    return { ...context, defaultModel: choice.model }
  })
  return { defaults, engines }
}

export function workItemEffort(choice: WorkDefault, model: string) {
  return model === choice.model ? choice.effort : null
}

export function createSettingsApi(db: Database.Database, notify: (change: CoreChange) => void): SettingsApi {
  type Row = { defaultFolder: string | null; userName: string; avatar: string | null; workDefaults: string }
  function getSettings() {
    const { defaultFolder, userName, avatar, workDefaults } = db.prepare<[], Row>(
      'SELECT defaultFolder, userName, avatar, workDefaults FROM app_settings'
    ).get()!
    return { onboardingDone: defaultFolder !== null, defaultFolder, userName, avatar, workDefaults: savedDefaults(workDefaults) }
  }
  const patchDefault = db.transaction((engine: EngineId, input: WorkDefaultPatch) => {
    const current = readWorkDefaults(db)[engine]
    for (const [key, value] of Object.entries(WorkDefaultPatch.parse(input))) {
      if (value !== undefined) Object.assign(current, { [key]: value })
    }
    db.prepare('UPDATE app_settings SET workDefaults = json_set(workDefaults, ?, json(?)) WHERE singleton = 1')
      .run('$.' + engine, JSON.stringify(current))
  })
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
      patchDefault.immediate(EngineId.parse(engine), value)
      return changed()
    }
  }
}
