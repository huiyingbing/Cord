import type Database from 'better-sqlite3'
import type { Run } from '../../contracts/conversation.js'
import type { CoreApi, CoreChange, CoreDeps } from '../../contracts/core.js'
import { workspaceNameKey, type MovePlace, type PlanConfig, type WorkItem, type WorkspaceView } from '../../contracts/workspace.js'
import { dayDifference } from '../data/dates.js'
import { recordDate } from '../data/signatures.js'
import { insertUsage, planConfirmed } from '../data/usage.js'
import { buildProposal, type Proposal } from '../mcp/proposal.js'
import { createMainReminders } from '../reminders/main.js'
import type { OverviewUpdates } from '../reminders/overview.js'
import { assistantId, syncItemSession } from './conversations.js'
import { insertActivity, insertAssistantMessage } from './entries.js'
import { describeChanges, mergeSettings, toConfig, validateConfig } from './plan-config.js'
import { replacePendingPlans } from './plan-replacement.js'
import { lookupVersion, ownEdit } from './session-context.js'
import { cardDetails } from './workspace-lookup.js'
import { getDefaultFolder, getWorkModelContext } from './settings.js'
import { changeDueDate, editWorkItem, setWorkItemStatus } from './work-item.js'
import { listProgress } from './work-results.js'
import { getWorkspaceRecord, saveWorkspaceRecord, signature } from './workspace-record.js'
import { getPlan, getWorkspace, listActivity, readWorkspaces, workspaceOf, writeConfig } from './workspace-data.js'

type WorkspaceApi = Pick<CoreApi, 'listWorkspaces' | 'getWorkspace' | 'getWorkspaceConfig' | 'savePlanDraft'
  | 'applyPlan' | 'createWorkspace' | 'updateWorkspace' | 'updateWorkItem' | 'setWorkItemStatus'
  | 'checkReminders' | 'markReminderActed' | 'deliverWorkspace'
  | 'moveWorkspace' | 'moveWorkItem'
  | 'setWorkspacePinned' | 'setWorkspaceHidden' | 'deleteWorkspace' | 'listActivity'>

function move<T>(rows: T[], from: number, target: number, place: MovePlace): boolean {
  if (from === target) return false
  const to = target + (place === 'after' ? 1 : 0) - (from < target ? 1 : 0)
  if (from === to) return false
  const [moved] = rows.splice(from, 1)
  rows.splice(to, 0, moved!)
  return true
}

export function createWorkspaceStore(
  db: Database.Database, deps: CoreDeps, notify: (change: CoreChange) => void, discardDeletedSessions: () => void,
  overview: OverviewUpdates
) {
  const reminders = createMainReminders(db, deps)
  function write<T>(operation: (changes: CoreChange[]) => T, afterCommit?: (changes: CoreChange[]) => void): T {
    const changes: CoreChange[] = []
    const result = db.transaction(operation).immediate(changes)
    afterCommit?.(changes)
    if (changes.some(change => change.entity === 'conversation' && change.id === null)) discardDeletedSessions()
    changes.forEach(notify)
    return result
  }

  function propose(run: Run, input: Proposal) {
    return write(changes => {
      const view = input.workspaceId ? getWorkspace(db, input.workspaceId) : null
      const existing = view ? toConfig(view) : null
      const usedFolders = view ? [] : db.prepare('SELECT folder FROM workspace').pluck().all() as string[]
      const now = deps.now()
      const config = validateConfig(buildProposal(deps, input, existing, now, {
        ...getWorkModelContext(db, deps.engineContext()), defaultFolder: getDefaultFolder(db), usedFolders
      }))
      const proposed = JSON.stringify(config)
      const record = input.record?.map(text => text + signature(deps.t, 'assistant', null, now)).join('\n') ?? ''
      const id = deps.newId()
      db.prepare(`
        INSERT INTO plan (id, conversationId, runId, workspaceId, proposed, draft, createdAt, proposedCount, proposedEfforts, record)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, run.conversationId, run.id, input.workspaceId ?? null, proposed, proposed, now, input.items.length,
        view ? JSON.stringify(view.items.map(item => item.effort)) : null, record)
      const replacement = view ? undefined : replacePendingPlans(db, run.conversationId, id, config.name, record, input.replaces)
      for (const oldId of replacement?.expired ?? []) changes.push({ entity: 'plan', id: oldId })
      changes.push({ entity: 'plan', id })
      changes.push(insertUsage(db, deps, now, {
        event: 'plan_proposed', planId: id, items: input.items.length
      }, input.workspaceId))
      return { planId: id, seen: view ? undefined : lookupVersion(db, { planId: id }), inherited: replacement?.inherited }
    })
  }

  function update<T extends WorkspaceView | WorkItem>(operation: (changes: CoreChange[]) => T, scan = true) {
    let workspaceId: string | undefined
    return write(changes => {
      const result = operation(changes)
      if (changes.some(c => c.entity === 'workspace' || c.entity === 'work_item')) {
        workspaceId = 'workspace' in result ? overview.invalidate(result) : overview.invalidateItem(result.id)
      }
      if (scan) reminders.scan(changes)
      return result
    }, changes => {
      if (workspaceId) changes.unshift(overview.enqueue(workspaceId))
    })
  }

  function save(
    changes: CoreChange[], before: WorkspaceView | null, config: PlanConfig, now: number,
    actor: 'user' | 'assistant' = 'user', background = ''
  ): WorkspaceView {
    if (config.name !== before?.workspace.name) {
      const key = workspaceNameKey(config.name)
      const others = db.prepare<[string | null], { name: string }>('SELECT name FROM workspace WHERE id IS NOT ?')
        .all(before?.workspace.id ?? null)
      if (others.some(row => workspaceNameKey(row.name) === key)) throw new Error('CORE_NAME_TAKEN')
    }
    const edits = before ? describeChanges(before, config, deps.t) : []
    if (before && !edits.length) return before
    let archivedProgress = false
    if (before) {
      changes.push({ entity: 'plan', id: null })
      const previous = new Map(before.items.map(item => [item.id, item]))
      for (const row of config.items) {
        const item = previous.get(row.key)
        if (item) syncItemSession(db, changes, item, row)
        previous.delete(row.key)
      }
      for (const { id, title } of previous.values()) {
        for (const { author, text, createdAt } of listProgress(db, id)) {
          const summary = deps.t('activity.progressOfDeleted', { title, text })
          insertActivity(db, deps, before.workspace.id, author, summary, createdAt)
          archivedProgress = true
        }
      }
      if (previous.size) changes.push({ entity: 'conversation', id: null },
        { entity: 'reminder', id: null })
    }
    const workspaceId = writeConfig(db, deps, before, config, now)
    if (config.name !== before?.workspace.name) {
      const name = config.name
      const lines = before
        ? [getWorkspaceRecord(db, workspaceId).text, deps.t('record.workspaceRenamed', { name, date: recordDate(now) })]
        : [deps.t('record.workspaceName', { name }), background]
      saveWorkspaceRecord(db, workspaceId, lines.filter(Boolean).join('\n'), now)
      changes.push({ entity: 'workspace_record', id: workspaceId })
    }
    const text = before
      ? deps.t('activity.workspaceEdited', { changes: edits.join(deps.t('activity.separator')) })
      : deps.t(actor === 'user' ? 'activity.workspaceCreatedByUser' : 'activity.workspaceCreated',
        { name: config.name, count: config.items.length })
    const activity = insertActivity(db, deps, workspaceId, actor, text, now)
    changes.push({ entity: 'workspace', id: workspaceId }, { entity: 'work_item', id: null },
      archivedProgress ? { entity: 'activity', id: null } : activity)
    return getWorkspace(db, workspaceId)
  }

  function recordCreation(changes: CoreChange[], { workspace, items }: WorkspaceView, now: number) {
    changes.push(insertUsage(db, deps, now, {
      event: 'workspace_created', items: items.length,
      deadlineDays: workspace.deadline ? dayDifference(now, workspace.deadline) : null
    }, workspace.id))
  }

  function setFlag(id: string, flag: 'pinned' | 'hidden', value: boolean) {
    if (!db.prepare(`UPDATE workspace SET ${flag} = ? WHERE id = ?`).run(Number(value), id).changes) {
      throw new Error('CORE_WORKSPACE_NOT_FOUND')
    }
    notify({ entity: 'workspace', id })
  }

  const api: WorkspaceApi = {
    listWorkspaces: db.transaction(() => readWorkspaces(db)),
    getWorkspace: db.transaction((id: string) => getWorkspace(db, id)),
    getWorkspaceConfig: db.transaction((id: string) => toConfig(getWorkspace(db, id))),
    listActivity: id => listActivity(db, id),
    savePlanDraft(id, draft) {
      return write(changes => {
        const plan = getPlan(db, id)
        if (plan.status !== 'open') throw new Error('CORE_PLAN_ALREADY_APPLIED')
        const config = validateConfig(draft, true)
        const changed = plan.workspaceId === null && cardDetails(id, plan.draft) !== cardDetails(id, config)
        db.prepare('UPDATE plan SET draft = ?, lookupVersion = lookupVersion + ? WHERE id = ?')
          .run(JSON.stringify(config), Number(changed), id)
        changes.push({ entity: 'plan', id })
        return { ...plan, draft: config }
      })
    },
    applyPlan(id, input) {
      return update(changes => {
        const plan = getPlan(db, id)
        const before = plan.workspaceId ? getWorkspace(db, plan.workspaceId) : null
        if (plan.status === 'applied') {
          if (!before) throw new Error('CORE_WORKSPACE_NOT_FOUND')
          return before
        }
        const config = validateConfig(input)
        const now = deps.now()
        const background = before ? '' : db.prepare<[string], { record: string }>(
          'SELECT record FROM plan WHERE id = ?'
        ).get(id)!.record
        const view = save(changes, before, config, now, before ? 'user' : 'assistant', background)
        db.prepare(`
          UPDATE plan SET workspaceId = ?, record = '', status = 'applied', draft = ?, appliedAt = ? WHERE id = ?
        `).run(view.workspace.id, JSON.stringify(config), now, id)
        changes.push({ entity: 'plan', id })
        const { name, items } = config
        changes.push(insertUsage(db, deps, now, planConfirmed(db, plan, config), view.workspace.id))
        if (!before) recordCreation(changes, view, now)
        const text = before
          ? deps.t('assistant.workspaceUpdated', { name })
          : deps.t('assistant.workspaceCreated', { name, count: items.length, first: items[0]!.title })
        changes.push(insertAssistantMessage(db, deps, plan.conversationId, text, now))
        return view
      })
    },
    createWorkspace(input) {
      return update(changes => {
        const config = validateConfig(input)
        const now = deps.now()
        const view = save(changes, null, config, now)
        recordCreation(changes, view, now)
        return view
      })
    },
    updateWorkspace(id, input, base) {
      return update(changes => {
        const before = getWorkspace(db, id)
        const config = mergeSettings(toConfig(before), input, base)
        return save(changes, before, validateConfig(config), deps.now())
      })
    },
    updateWorkItem(id, patch, entry) {
      return update(changes => editWorkItem(db, deps, changes, id, patch, entry))
    },
    setWorkItemStatus(id, status, entry) {
      return update(changes => setWorkItemStatus(db, deps, changes, id, status, entry))
    },
    checkReminders() {
      write(changes => {
        reminders.scan(changes)
        overview.checkAlerts(changes)
      }, overview.resume)
    },
    markReminderActed: id => write(changes => reminders.markActed(changes, id)),
    deliverWorkspace: id => update(changes => reminders.deliver(changes, id), false),
    moveWorkspace(id, targetId, place) {
      write(changes => {
        const rows = db.prepare<[], { id: string; pinned: number; position: number }>(
          'SELECT id, pinned, position FROM workspace ORDER BY position DESC, seq DESC'
        ).all()
        const from = rows.findIndex(row => row.id === id)
        const target = rows.findIndex(row => row.id === targetId)
        if (from < 0 || target < 0) throw new Error('CORE_WORKSPACE_NOT_FOUND')
        if (rows[from]!.pinned !== rows[target]!.pinned) throw new Error('CORE_MOVE_NOT_ALLOWED')
        if (!move(rows, from, target, place)) return
        const set = db.prepare('UPDATE workspace SET position = ? WHERE id = ?')
        rows.forEach((row, index) => {
          const position = rows.length - index
          if (row.position !== position) set.run(position, row.id)
        })
        changes.push({ entity: 'workspace', id })
      })
    },
    moveWorkItem(id, targetId, place) {
      let refresh: string | undefined
      write(changes => {
        const workspaceId = workspaceOf(db, id)
        if (workspaceId !== workspaceOf(db, targetId)) throw new Error('CORE_MOVE_NOT_ALLOWED')
        const before = getWorkspace(db, workspaceId)
        const config = toConfig(before)
        const from = config.items.findIndex(item => item.key === id)
        const to = config.items.findIndex(item => item.key === targetId)
        if (!move(config.items, from, to, place)) return
        const after = save(changes, before, config, deps.now())
        if (before.nextItemId !== after.nextItemId || overview.pending(workspaceId)) {
          refresh = overview.invalidate(after)
        }
        reminders.scan(changes)
      }, changes => {
        if (refresh) changes.unshift(overview.enqueue(refresh))
      })
    },
    setWorkspacePinned: (id, value) => setFlag(id, 'pinned', value),
    setWorkspaceHidden: (id, value) => setFlag(id, 'hidden', value),
    deleteWorkspace(id) {
      write(changes => {
        const { workspace } = getWorkspace(db, id)
        const conversationId = assistantId(db)
        db.prepare("DELETE FROM plan WHERE workspaceId = ? AND status = 'open'").run(id)
        db.prepare('DELETE FROM workspace WHERE id = ?').run(id)
        changes.push({ entity: 'workspace', id }, { entity: 'work_item', id: null },
          { entity: 'plan', id: null }, { entity: 'activity', id: null }, { entity: 'workspace_record', id },
          { entity: 'conversation', id: null }, { entity: 'reminder', id: null })
        if (conversationId) {
          const text = deps.t('assistant.workspaceDeleted', { name: workspace.name })
          changes.push(insertAssistantMessage(db, deps, conversationId, text, deps.now()))
        }
      })
    }
  }

  function setDueDate(id: string, due: string | null, scope: string | null, actor: 'assistant' | Run['engine']) {
    let workspaceId: string | undefined
    return write(changes => {
      const target = scope === null ? { workspaceId: workspaceOf(db, id) } : null
      const { result, change } = ownEdit(db, target, () => changeDueDate(db, deps, changes, id, due, scope, actor))
      if (result.changed) {
        changes.push({ entity: 'plan', id: null })
        workspaceId = overview.invalidateItem(id)
        reminders.scan(changes)
      }
      return { ...result, change }
    }, changes => {
      if (workspaceId) changes.unshift(overview.enqueue(workspaceId))
    })
  }

  return { api, propose, setDueDate }
}
