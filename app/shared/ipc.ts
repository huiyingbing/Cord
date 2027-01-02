// Every method the interface can call, with Zod schemas for its input and output.

import { z } from 'zod'
import { BackupInfo, RestoreResult } from '../../contracts/backup.js'
import { AppSettings, Conversation, ConversationConfig, ConversationView, FileRef, Message, Run, UserAvatar, WorkDefaultPatch } from '../../contracts/conversation.js'
import { ChangeLines, EngineCapabilities, EngineId, QuotaWindow, RunningCommand } from '../../contracts/engine.js'
import { UiLanguage } from '../../contracts/i18n.js'
import type { CoreChange } from '../../contracts/core.js'
import { SearchResult } from '../../contracts/search.js'
import { WorkItemStatus } from '../../contracts/status.js'
import { EditEntry, ExportResult, StatusEntry, UsageRecord } from '../../contracts/usage.js'
import { Activity, Artifact, ItemActivity, MovePlace, OverviewReminder, Plan, PlanConfig, Progress, Reminder, WorkItem, WorkItemPatch, WorkspaceRecord, WorkspaceView } from '../../contracts/workspace.js'
import { INSTRUCTIONS_MAX, SEARCH_MAX, USER_NAME_MAX } from './limits.js'

export const EngineState = z.object({
  engine: EngineId,
  installed: z.boolean(),
  version: z.string().nullable(),
  loggedIn: z.boolean(),
  plan: z.string().nullable(),
  loginWaiting: z.boolean()
})
export type EngineState = z.infer<typeof EngineState>

export const UpdateResult = z.object({ version: z.string(), notes: z.object({ zh: z.string(), en: z.string() }) }).nullable()
export type UpdateResult = z.infer<typeof UpdateResult>

export const PanePrefs = z.object({ left: z.number().min(0).max(10_000), right: z.number().min(0).max(10_000), leftOpen: z.boolean() })
export type PanePrefs = z.infer<typeof PanePrefs>

export const FoldedPrefs = z.array(z.string().min(1)).max(10_000)

export const ModelNames = z.partialRecord(EngineId, z.record(z.string(), z.string()))
export type ModelNames = z.infer<typeof ModelNames>

const Id = z.string().min(1)

export const ipcMethods = {
  'app.getInfo': {
    input: z.undefined(),
    output: z.object({ version: z.string(), language: z.enum(UiLanguage), home: z.string(), panes: PanePrefs.optional(), folded: FoldedPrefs, modelNames: ModelNames, fullScreen: z.boolean(), dataError: z.enum(['unreadable', 'too_new']).nullable() })
  },
  'app.setLanguage': { input: z.object({ language: z.enum(UiLanguage) }), output: z.undefined() },
  'app.setPanes': { input: PanePrefs, output: z.undefined() },
  'app.setFolded': { input: FoldedPrefs, output: z.undefined() },
  'app.quit': { input: z.undefined(), output: z.undefined() },
  'update.check': { input: z.undefined(), output: UpdateResult },
  'update.open': { input: z.undefined(), output: z.undefined() },

  'data.info': { input: z.undefined(), output: z.object({ path: z.string(), size: z.number() }) },
  'data.reveal': { input: z.undefined(), output: z.undefined() },
  'data.export': { input: z.undefined(), output: ExportResult },
  'backup.list': { input: z.undefined(), output: z.array(BackupInfo) },
  'backup.pick': { input: z.undefined(), output: BackupInfo.nullable() },
  'backup.restore': { input: z.object({ path: z.string().min(1) }), output: RestoreResult },
  'usage.list': { input: z.undefined(), output: z.array(UsageRecord) },
  'usage.export': { input: z.undefined(), output: z.string() },
  'usage.clear': { input: z.undefined(), output: z.undefined() },
  'settings.get': { input: z.undefined(), output: AppSettings },
  'settings.setUserName': { input: z.object({ name: z.string().max(USER_NAME_MAX) }), output: AppSettings },
  'settings.setAvatar': { input: z.object({ avatar: UserAvatar.nullable() }), output: AppSettings },
  'settings.setWorkDefault': { input: z.object({ engine: EngineId, patch: WorkDefaultPatch }), output: AppSettings },
  'onboarding.suggestedFolder': { input: z.undefined(), output: z.string() },
  'onboarding.pickFolder': { input: z.undefined(), output: z.string().nullable() },
  'onboarding.complete': { input: z.object({ defaultFolder: z.string().min(1) }), output: AppSettings },

  'engines.detect': { input: z.undefined(), output: z.array(EngineState) },
  'engines.quota': { input: z.object({ engine: EngineId }), output: z.array(QuotaWindow).nullable() },
  'engines.capabilities': { input: z.object({ engine: EngineId }), output: EngineCapabilities.nullable() },
  'engines.login': { input: z.object({ engine: EngineId }), output: z.undefined() },
  'engines.cancelLogin': { input: z.object({ engine: EngineId }), output: z.undefined() },

  'assistant.open': { input: z.undefined(), output: Conversation.nullable() },
  'conversation.view': { input: z.object({ conversationId: Id }), output: ConversationView },
  'conversation.updateConfig': {
    input: z.object({ conversationId: Id, patch: ConversationConfig.partial() }),
    output: Conversation
  },
  'message.send': { input: z.object({ conversationId: Id, text: z.string().min(1).max(200_000), refs: z.array(FileRef).max(200).optional() }), output: Message },
  'message.openFile': { input: z.object({ conversationId: Id, messageId: Id, file: z.number().int().nonnegative() }), output: z.undefined() },
  'message.openLink': { input: z.object({ conversationId: Id, from: Id, url: z.string().min(1).max(20_000) }), output: z.undefined() },
  'message.withdraw': { input: z.object({ messageId: Id }), output: z.boolean() },
  'run.stop': { input: z.object({ conversationId: Id }), output: z.undefined() },
  'run.retry': { input: z.object({ runId: Id }), output: Run },
  'command.list': { input: z.undefined(), output: z.array(RunningCommand) },
  'command.output': { input: z.object({ id: Id }), output: z.string().nullable() },
  'command.stop': { input: z.object({ id: Id }), output: z.undefined() },
  'run.fileChange': { input: z.object({ runId: Id, path: z.string().min(1) }), output: ChangeLines.nullable() },
  'approval.respond': {
    input: z.object({ runId: Id, requestId: Id, decision: z.enum(['approve', 'deny']) }),
    output: z.undefined()
  },

  'instructions.get': { input: z.undefined(), output: z.string() },
  'instructions.set': { input: z.object({ text: z.string().max(INSTRUCTIONS_MAX) }), output: z.undefined() },
  'memory.get': { input: z.undefined(), output: z.string() },
  'memory.set': { input: z.object({ text: z.string(), base: z.string() }), output: z.string() },

  'workspace.list': { input: z.undefined(), output: z.array(WorkspaceView) },
  'plan.saveDraft': { input: z.object({ planId: Id, draft: PlanConfig }), output: Plan },
  'plan.apply': { input: z.object({ planId: Id, config: PlanConfig }), output: WorkspaceView },
  'workspace.create': { input: z.object({ config: PlanConfig }), output: WorkspaceView },
  'workspace.config': { input: z.object({ workspaceId: Id }), output: PlanConfig },
  'workspace.update': { input: z.object({ workspaceId: Id, config: PlanConfig, base: PlanConfig }), output: WorkspaceView },
  'workspace.setPinned': { input: z.object({ workspaceId: Id, pinned: z.boolean() }), output: z.undefined() },
  'workspace.move': { input: z.object({ workspaceId: Id, targetId: Id, place: MovePlace }), output: z.undefined() },
  'workItem.move': { input: z.object({ workItemId: Id, targetId: Id, place: MovePlace }), output: z.undefined() },
  'workspace.setHidden': { input: z.object({ workspaceId: Id, hidden: z.boolean() }), output: z.undefined() },
  'workspace.delete': { input: z.object({ workspaceId: Id }), output: z.undefined() },

  'workspace.records': {
    input: z.object({ workspaceId: Id }),
    output: z.object({ activity: z.array(Activity), progress: z.array(Progress), record: WorkspaceRecord })
  },
  'workspace.reminder': { input: z.object({ workspaceId: Id }), output: OverviewReminder },
  'workspace.deliver': { input: z.object({ workspaceId: Id }), output: WorkspaceView },
  'reminder.acted': { input: z.object({ reminderId: Id }), output: Reminder },
  'search.query': { input: z.object({ query: z.string().max(SEARCH_MAX) }), output: SearchResult },
  'progress.write': { input: z.object({ workItemId: Id, text: z.string().min(1) }), output: Progress },
  'workItem.setStatus': { input: z.object({ workItemId: Id, status: WorkItemStatus, entry: StatusEntry }), output: WorkItem },
  'record.get': { input: z.object({ workspaceId: Id }), output: WorkspaceRecord },
  'record.set': { input: z.object({ workspaceId: Id, text: z.string(), base: z.string() }), output: WorkspaceRecord },

  'workItem.activity': { input: z.undefined(), output: z.array(ItemActivity) },
  'workItem.enter': { input: z.object({ workItemId: Id }), output: Conversation },
  'workItem.update': { input: z.object({ workItemId: Id, patch: WorkItemPatch, entry: EditEntry }), output: WorkItem },
  'artifact.list': { input: z.object({ workItemId: Id }), output: z.array(z.object({ artifact: Artifact, size: z.number().nullable() })) },
  'artifact.names': { input: z.object({ workspaceId: Id }), output: z.record(z.string(), z.array(z.string())) },
  'artifact.open': { input: z.object({ workItemId: Id, artifactId: Id }), output: z.undefined() },
  'artifact.reveal': { input: z.object({ workItemId: Id, artifactId: Id }), output: z.undefined() },
  'workspace.files': {
    input: z.object({ workItemId: Id }),
    output: z.array(z.object({ name: z.string(), path: z.string(), output: z.string().nullable(), dir: z.string() }))
  }
} as const

export type IpcMethods = typeof ipcMethods
export type IpcMethodName = keyof IpcMethods
export type IpcInput<M extends IpcMethodName> = z.infer<IpcMethods[M]['input']>
export type IpcOutput<M extends IpcMethodName> = z.infer<IpcMethods[M]['output']>

export type CordEvent =
  | ({ type: 'core' } & CoreChange)
  | { type: 'login'; engine: EngineId; ok: boolean }
  | { type: 'engines' }
  | { type: 'commands'; list: RunningCommand[] }
  | { type: 'fullScreen'; on: boolean }

export interface CordBridge {
  invoke<M extends IpcMethodName>(method: M, input: IpcInput<M>): Promise<IpcOutput<M>>
  on(listener: (event: CordEvent) => void): () => void
}

export { IPC_CHANNEL, EVENT_CHANNEL } from './channel.js'
