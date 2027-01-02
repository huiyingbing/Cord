// Queues messages, starts and stops runs, and recovers work after a crash.

import type Database from 'better-sqlite3'
import type { CoreApi, CoreChange, CoreDeps } from '../../contracts/core.js'
import type { EngineId, EngineRun, Step } from '../../contracts/engine.js'
import { assistantInstructions, workItemInstructions } from '../assistant/instructions.js'
import { createEventStore, runChange } from '../db/run-events.js'
import { createRunStore, type Dispatch, type Outcome, type QueuedMessages } from '../db/runs.js'
import type { SessionContext } from '../db/session-context.js'
import { getWorkModelContext, type ApprovalUpdates } from '../db/settings.js'
import { createProgressWriter } from '../db/work-results.js'
import { assistantHandoffFlags, hasRecentWorkItemConversation } from '../handoff/materials.js'
import { createMcpAccess, stepList, type HandoffRequest } from '../mcp/server.js'
import { createOverviewStore, type OverviewUpdates } from '../reminders/overview.js'
import { createAssistantQueue } from './summary.js'

type RunApi = Pick<CoreApi, 'enterWorkItem' | 'sendMessage' | 'withdrawMessage' | 'stopRun' | 'retryRun' | 'startFollowUp'
  | 'respondApproval' | 'idle'>

interface ActiveRun {
  session: SessionContext
  dispatch: Dispatch
  workspaceId: string | null
  handle: EngineRun
  mcpToken: string | null
  canRetry: boolean
  skipSummary: boolean
  replyLength: number
  stopping: 'completed' | 'stopped' | null
  output?: Promise<void>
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
  let waitingAssistant: QueuedMessages | Dispatch | null = null
  function waitingRetry(engine: EngineId) {
    if (waitingAssistant && 'run' in waitingAssistant && waitingAssistant.run.engine === engine) {
      return waitingAssistant
    }
  }
  const approvals: ApprovalUpdates = {
    waitingRunId: engine => waitingRetry(engine)?.run.id,
    committed(engine, mode) {
      const pending = waitingRetry(engine)
      if (pending) pending.run.approvalMode = mode
      for (const { dispatch, handle, stopping } of active.values()) {
        if (!stopping && dispatch.run.engine === engine) handle.setApprovalMode(mode)
      }
      notify({ entity: 'settings', id: null })
      notify({ entity: 'conversation', id: null })
    }
  }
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
    if (pending && 'run' in pending) {
      launch(pending, { announced: true })
    } else if (pending) {
      const dispatch = store.dispatchQueued(pending)
      if (dispatch) launch(dispatch)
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
    const { run } = current.dispatch
    if (active.get(run.conversationId) !== current) return
    const autoRetry = current.canRetry && outcome.status === 'failed'
      && (outcome.errorKind === 'network' || outcome.errorKind === 'provider_error')
    const { next, usage, notice, summary, waitingForAssistant } = store.finish(current.dispatch, outcome, autoRetry, {
      skipSummary: current.skipSummary, session: current.session, assistantBusy: jobs.running
    })
    active.delete(run.conversationId)
    if (waitingForAssistant) waitingAssistant = waitingForAssistant
    if (summary) jobs.enqueue(summary)
    if (next) launch(next, { canRetry: !autoRetry })
    notify(runChange(run))
    if (usage) notify(usage)
    if (notice) notify(notice)
    scheduleAssistant()
  }

  async function consume(current: ActiveRun) {
    const { run } = current.dispatch
    let outcome: Outcome = { status: 'failed', errorKind: 'crashed' }
    try {
      for await (const event of current.handle.events) {
        if (active.get(run.conversationId) !== current) return
        if (current.stopping) {
          if (event.type === 'turn_end' || event.type === 'error' || event.type === 'session_lost') break
          if (event.type !== 'file_changes' && event.type !== 'compacted') continue
        }
        if (event.type === 'session_lost') {
          current.mcpToken = null
          if (current.dispatch.sessionId === null) break
          const replacement = store.restartSession(current.dispatch)
          active.delete(run.conversationId)
          const restarted = launch(replacement, { announced: true, canRetry: current.canRetry })
          if (replacement.approvalChanged) notify({ entity: 'conversation', id: run.conversationId })
          if (restarted.status === 'failed') scheduleAssistant()
          else if (restarted.approvalMode !== run.approvalMode) notify(runChange(restarted))
          return
        }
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
        if (event.type === 'steps') {
          const parsed = stepList.safeParse(event.steps)
          if (parsed.success) updateSteps(run, parsed.data)
          continue
        }
        if (event.type === 'text_delta') {
          const change = events.appendText(run, current.replyLength, event.text)
          if (change) {
            current.replyLength += event.text.length
            notify(change)
          }
          continue
        }
        const change = events.save(run, current.session, event)
        if (change) notify(change)
      }
    } catch {
      outcome = { status: 'failed', errorKind: 'crashed' }
    }
    if (!current.stopping) finish(current, outcome)
  }

  function launch(dispatch: Dispatch, { canRetry = true, announced = false, followUp = false } = {}) {
    const { run, effort, prompt, sessionId } = dispatch
    let handle: EngineRun
    let session: SessionContext
    let workspaceId: string | null
    const mcp = createMcpAccess(deps.mcpUrl)
    try {
      const context = store.context(dispatch)
      session = context.session
      const { folders, customInstructions, memory, workspaceRecord } = context
      workspaceId = context.item?.workspaceId ?? null
      const cordInstructions = context.item
        ? workItemInstructions(context.item, hasRecentWorkItemConversation(dispatch.handoff))
        : assistantInstructions(
          run.startedAt, getWorkModelContext(db, deps.engineContext()).engines, context.directory,
          assistantHandoffFlags(dispatch.handoff)
        )
      handle = deps.engines[run.engine].start({
        runId: run.id, conversationId: run.conversationId, followUp, sessionId, prompt,
        model: run.model, effort, approvalMode: run.approvalMode,
        cordRules: session.cordRules, rulesUpdated: session.rulesUpdated, cordInstructions,
        customInstructions, memory, workspaceRecord, handoff: dispatch.handoff,
        folders, allowedTools: ['web_search'], mcp
      })
    } catch {
      const { finished, usage } = store.finish(dispatch, { status: 'failed', errorKind: 'crashed' }, false)
      if (announced) notify(runChange(run))
      else notifyDispatch(dispatch)
      if (usage) notify(usage)
      return finished
    }
    const current: ActiveRun = {
      dispatch, workspaceId, session, handle, canRetry, skipSummary: false, replyLength: 0, stopping: null, mcpToken: mcp?.token ?? null
    }
    active.set(run.conversationId, current)
    current.output = consume(current)
    if (!announced) notifyDispatch(dispatch)
    return { ...run, userMessageIds: [...run.userMessageIds] }
  }

  function notifyDispatch({ run, messageIds, approvalChanged, workItemId }: Dispatch) {
    const { conversationId } = run
    if (workItemId !== null) overview.dispatched(workItemId)
    if (approvalChanged) notify({ entity: 'conversation', id: conversationId })
    for (const id of messageIds) notify({ entity: 'message', id, conversationId })
    notify({ entity: 'message', id: run.replyMessageId, conversationId })
    notify(runChange(run))
  }

  function launchConversationRun(dispatch: Dispatch, options?: { followUp: boolean }) {
    const run = launch(dispatch, options)
    if (dispatch.workItemId === null && run.status === 'failed') scheduleAssistant()
    return run
  }

  async function requestStop(current: ActiveRun) {
    try {
      await current.handle.stop()
      await current.output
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
      current.replyLength = 0
      current.mcpToken = null
    }
    current.exit = requestStop(current).finally(() => { current.exit = undefined })
    if (question !== undefined) notify({ entity: 'message', id: run.replyMessageId, conversationId: run.conversationId })
    notify(runChange(run))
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
      if (waitingForAssistant) waitingAssistant ??= waitingForAssistant
      if (dispatch) launchConversationRun(dispatch)
      else notify({ entity: 'message', id: message.id, conversationId })
      return message
    },
    withdrawMessage(messageId) {
      const withdrawn = store.withdraw(messageId)
      if (!withdrawn) return false
      notify({ entity: 'message', id: messageId, conversationId: withdrawn.conversationId })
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
      return launchConversationRun(dispatch)
    },
    startFollowUp(input) {
      const pending = waitingAssistant && 'conversationId' in waitingAssistant && waitingAssistant.conversationId === input.conversationId
        ? waitingAssistant : null
      const dispatch = store.startFollowUp(input, pending?.afterSeq)
      if (!dispatch) return null
      if (pending) waitingAssistant = null
      return launchConversationRun(dispatch, { followUp: true })
    },
    async stopRun(conversationId) {
      const current = active.get(conversationId)
      if (current) await beginStop(current)
      else if (waitingAssistant && 'run' in waitingAssistant && waitingAssistant.run.conversationId === conversationId) {
        const { finished } = store.finish(waitingAssistant, { status: 'stopped' }, false)
        waitingAssistant = null
        notify(runChange(finished))
      }
    },
    async respondApproval(runId, requestId, decision) {
      const current = Array.from(active.values()).find(entry => entry.dispatch.run.id === runId)
      if (!current || current.stopping || !events.claimApproval(runId, requestId)) {
        throw new Error('CORE_APPROVAL_NOT_PENDING')
      }
      const response = current.handle.respondApproval(requestId, decision)
      notify(runChange(current.dispatch.run))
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

  function updateSteps(run: Dispatch['run'], steps: Step[]) {
    const current = requireActiveRun(run)
    const change = events.save(run, current.session, { type: 'steps', steps })
    if (change) notify(change)
  }

  scheduleAssistant()

  return {
    api,
    updates,
    approvals,
    updateSteps,
    getOverviewReminder: overview.get,
    handToAssistant(run: Dispatch['run'], workItemId: string, input: HandoffRequest) {
      const current = requireActiveRun(run)
      const changes = store.queueHandoff(run, workItemId, input)
      changes.forEach(notify)
      scheduleAssistant()
      current.skipSummary = true
    },
    updateProgress(run: Dispatch['run'], workItemId: string, text: string) {
      const current = requireActiveRun(run)
      writeProgress({ run, workItemId }, text)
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
        current.replyLength = 0
        if (!current.exit) void requestStop(current)
      }
      jobs.discardDeletedSessions()
      resolveIdle()
    },
    getMcpRun(token: string) {
      if (!token) return undefined
      const current = Array.from(active.values()).find(entry => entry.mcpToken === token)
      return current && {
        run: current.dispatch.run, reads: current.session.reads, workspaceId: current.workspaceId, workItemId: current.dispatch.workItemId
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
