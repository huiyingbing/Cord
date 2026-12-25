// Queues messages, starts and stops runs, and recovers work after a crash.

import type Database from 'better-sqlite3'
import type { CoreApi, CoreChange, CoreDeps } from '../../contracts/core.js'
import type { EngineRun } from '../../contracts/engine.js'
import { assistantInstructions, workItemInstructions } from '../assistant/instructions.js'
import { createEventStore } from '../db/run-events.js'
import { createRunStore, type Dispatch, type Outcome } from '../db/runs.js'
import { getWorkModelContext } from '../db/settings.js'
import { createProgressWriter } from '../db/work-results.js'
import { assistantHandoffFlags, hasRecentWorkItemConversation } from '../handoff/materials.js'
import { createMcpAccess } from '../mcp/server.js'
import { createOverviewStore, type OverviewUpdates } from '../reminders/overview.js'
import { createAssistantQueue } from './summary.js'

type RunApi = Pick<CoreApi, 'enterWorkItem' | 'sendMessage' | 'withdrawMessage' | 'stopRun' | 'retryRun' | 'respondApproval' | 'idle'>

interface ActiveRun {
  dispatch: Dispatch
  workspaceId: string | null
  handle: EngineRun
  mcpToken: string | null
  canRetry: boolean
  skipSummary: boolean
  stopping: 'completed' | 'stopped' | null
  exit?: Promise<void>
}

export function createCoordinator(db: Database.Database, deps: CoreDeps, notify: (change: CoreChange) => void) {
  const store = createRunStore(db, deps)
  const events = createEventStore(db)
  store.recover()

  const active = new Map<string, ActiveRun>()
  const overview = createOverviewStore(db, deps, notify)
  const updates: OverviewUpdates = {
    pending: overview.pending,
    invalidate: overview.invalidate,
    invalidateItem: overview.invalidateItem,
    checkAlerts: overview.checkAlerts,
    enqueue(id) {
      const job = overview.pending(id)
      if (job) {
        jobs.enqueueOverview(job)
        queueMicrotask(scheduleAssistant)
      }
      return { entity: 'reminder', id }
    },
    resume() {
      const pending = overview.unfinished()
      for (const job of pending) jobs.enqueueOverview(job)
      if (pending.length) queueMicrotask(scheduleAssistant)
    }
  }
  const writeProgress = createProgressWriter(db, deps, notify, updates)
  const jobs = createAssistantQueue(deps, store, writeProgress, overview, scheduleAssistant)
  let waitingAssistant: string | Dispatch | null = null
  const waiting = new Set<() => void>()
  function busy() {
    return active.size > 0 || jobs.pending || waitingAssistant !== null
  }

  function resolveIdle() {
    if (busy()) return
    for (const resolve of waiting) resolve()
    waiting.clear()
  }

  function assistantBusy() {
    return jobs.running || [...active.values()].some(entry => entry.dispatch.workItemId === null)
  }

  function scheduleAssistant() {
    if (!db.open || assistantBusy()) return
    const pending = waitingAssistant
    waitingAssistant = null
    if (typeof pending === 'string') {
      const dispatch = store.dispatchQueued(pending)
      if (dispatch) launch(dispatch)
    } else if (pending) {
      launch(pending, { announced: true })
    }
    while (db.open && !assistantBusy()) {
      const handoff = store.dispatchHandoff()
      if (!handoff) {
        jobs.startNext()
        break
      }
      launch(handoff)
    }
    resolveIdle()
  }

  function finish(current: ActiveRun, outcome: Outcome) {
    const { run, workItemId } = current.dispatch
    if (active.get(run.conversationId) !== current) return
    const autoRetry = current.canRetry && outcome.status === 'failed'
      && (outcome.errorKind === 'network' || outcome.errorKind === 'provider_error')
    const { next, usage, notice } = store.finish(current.dispatch, outcome, autoRetry)
    active.delete(run.conversationId)
    if (workItemId !== null && outcome.status === 'completed' && !current.skipSummary) {
      jobs.enqueue(run, workItemId)
    }
    if (next) launch(next, { canRetry: !autoRetry })
    notify({ entity: 'run', id: run.id })
    if (usage) notify(usage)
    if (notice) notify(notice)
    scheduleAssistant()
  }

  async function consume(current: ActiveRun) {
    const { run } = current.dispatch
    let outcome: Outcome = { status: 'failed', errorKind: 'crashed' }
    try {
      for await (const event of current.handle.events) {
        if (active.get(run.conversationId) !== current || current.stopping) return
        if (event.type === 'turn_end') {
          current.mcpToken = null
          outcome = { status: event.reason }
          break
        }
        if (event.type === 'error') {
          current.mcpToken = null
          outcome = { status: 'failed', errorKind: event.kind }
          break
        }
        const change = events.save(run, event)
        if (change) notify(change)
      }
    } catch {
      outcome = { status: 'failed', errorKind: 'crashed' }
    }
    if (!current.stopping) finish(current, outcome)
  }

  function launch(dispatch: Dispatch, { canRetry = true, announced = false } = {}) {
    const { run, config, prompt, sessionId } = dispatch
    let handle: EngineRun
    let workspaceId: string | null
    const mcp = createMcpAccess(deps.mcpUrl)
    try {
      const context = store.context(dispatch.workItemId)
      const { folders, customInstructions, memory, workspaceRecord } = context
      workspaceId = context.item?.workspaceId ?? null
      const cordInstructions = context.item
        ? workItemInstructions(context.item, hasRecentWorkItemConversation(dispatch.handoff))
        : assistantInstructions(
          run.startedAt, getWorkModelContext(db, deps.engineContext()).engines, context.workspaces, context.entered,
          assistantHandoffFlags(dispatch.handoff), context.plans
        )
      handle = deps.engines[run.engine].start({
        runId: run.id, sessionId, prompt, model: run.model, effort: config.effort, approvalMode: config.approvalMode,
        cordInstructions, customInstructions, memory, workspaceRecord, handoff: dispatch.handoff,
        folders, allowedTools: ['web_search'], mcp
      })
    } catch {
      const { finished, usage } = store.finish(dispatch, { status: 'failed', errorKind: 'crashed' }, false)
      if (announced) notify({ entity: 'run', id: run.id })
      else notifyDispatch(dispatch)
      if (usage) notify(usage)
      return finished
    }
    const current: ActiveRun = {
      dispatch, workspaceId, handle, canRetry, skipSummary: false, stopping: null, mcpToken: mcp?.token ?? null
    }
    active.set(run.conversationId, current)
    void consume(current)
    if (!announced) notifyDispatch(dispatch)
    return { ...run, userMessageIds: [...run.userMessageIds] }
  }

  function notifyDispatch({ run, sentIds, approvalChanged, workItemId }: Dispatch) {
    if (workItemId !== null) overview.dispatched(workItemId)
    if (approvalChanged) notify({ entity: 'conversation', id: run.conversationId })
    for (const id of sentIds) notify({ entity: 'message', id })
    notify({ entity: 'message', id: run.replyMessageId })
    notify({ entity: 'run', id: run.id })
  }

  function launchUserRun(dispatch: Dispatch) {
    const run = launch(dispatch)
    if (dispatch.workItemId === null && run.status === 'failed') scheduleAssistant()
    return run
  }

  async function requestStop(current: ActiveRun) {
    try {
      await current.handle.stop()
    } catch {
      if (active.get(current.dispatch.run.conversationId) !== current) return
      throw new Error('CORE_ENGINE_STOP_FAILED')
    }
    finish(current, { status: current.stopping ?? 'stopped' })
  }

  function beginStop(current: ActiveRun, question?: string) {
    if (current.exit) return current.exit
    const { run } = current.dispatch
    if (!current.stopping) {
      store.stopping(run, question)
      current.stopping = question === undefined ? 'stopped' : 'completed'
      current.mcpToken = null
    }
    current.exit = requestStop(current).finally(() => { current.exit = undefined })
    if (question !== undefined) notify({ entity: 'message', id: run.replyMessageId })
    notify({ entity: 'run', id: run.id })
    return current.exit
  }

  const api: RunApi = {
    enterWorkItem(workItemId) {
      const { conversation, changes, dispatch } = store.enter(workItemId)
      if (dispatch) launch(dispatch)
      changes.forEach(notify)
      return conversation
    },
    sendMessage(conversationId, text, refs) {
      const { message, dispatch, waitingForAssistant } = store.send(conversationId, text, refs, jobs.running)
      if (waitingForAssistant) waitingAssistant = conversationId
      if (dispatch) launchUserRun(dispatch)
      else notify({ entity: 'message', id: message.id })
      return message
    },
    withdrawMessage(messageId) {
      if (!store.withdraw(messageId)) return false
      notify({ entity: 'message', id: messageId })
      scheduleAssistant()
      return true
    },
    retryRun(runId) {
      const dispatch = store.retry(runId)
      if (jobs.running && dispatch.workItemId === null) {
        waitingAssistant = dispatch
        notifyDispatch(dispatch)
        return { ...dispatch.run, userMessageIds: [...dispatch.run.userMessageIds] }
      }
      return launchUserRun(dispatch)
    },
    async stopRun(conversationId) {
      const current = active.get(conversationId)
      if (current) await beginStop(current)
      else if (waitingAssistant && typeof waitingAssistant !== 'string' && waitingAssistant.run.conversationId === conversationId) {
        const { finished } = store.finish(waitingAssistant, { status: 'stopped' }, false)
        waitingAssistant = null
        notify({ entity: 'run', id: finished.id })
      }
    },
    async respondApproval(runId, requestId, decision) {
      const current = Array.from(active.values()).find(entry => entry.dispatch.run.id === runId)
      if (!current || current.stopping || !events.claimApproval(runId, requestId)) {
        throw new Error('CORE_APPROVAL_NOT_PENDING')
      }
      const response = current.handle.respondApproval(requestId, decision)
      notify({ entity: 'run', id: runId })
      await response
    },
    async idle() {
      if (busy()) await new Promise<void>(resolve => waiting.add(resolve))
    }
  }

  function requireActiveRun(run: Dispatch['run']) {
    const current = active.get(run.conversationId)
    if (!current || current.dispatch.run !== run || current.stopping) throw new Error('CORE_RUN_NOT_ACTIVE')
    return current
  }

  scheduleAssistant()

  return {
    api,
    updates,
    getOverviewReminder: overview.get,
    handToAssistant(run: Dispatch['run'], workItemId: string, topic: string) {
      const current = requireActiveRun(run)
      const changes = store.queueHandoff(run, workItemId, topic)
      changes.forEach(notify)
      scheduleAssistant()
      current.skipSummary = true
    },
    updateProgress(run: Dispatch['run'], workItemId: string, text: string) {
      const current = requireActiveRun(run)
      writeProgress(run, workItemId, text, run.engine)
      current.skipSummary = true
    },
    askUser(run: Dispatch['run'], question: string) {
      const current = active.get(run.conversationId)
      if (!current || current.dispatch.run.id !== run.id || current.stopping) throw new Error('CORE_RUN_NOT_ACTIVE')
      void beginStop(current, question).catch(() => {})
    },
    discardDeletedSessions() {
      for (const [id, current] of active) {
        if (current.workspaceId === null || store.hasActiveRun(id)) continue
        active.delete(id)
        if (!current.exit) void requestStop(current)
      }
      jobs.discardDeletedSessions()
      resolveIdle()
    },
    getMcpRun(token: string) {
      if (!token) return undefined
      const current = Array.from(active.values()).find(entry => entry.mcpToken === token)
      return current && {
        run: current.dispatch.run, workspaceId: current.workspaceId, workItemId: current.dispatch.workItemId
      }
    },
    close() {
      active.clear()
      waitingAssistant = null
      jobs.close()
      resolveIdle()
    }
  }
}
