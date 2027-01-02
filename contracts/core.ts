// The interface between the app and core. The app supplies time, IDs, translations and engines, which keeps core deterministic and easy to test.

import type { AppSettings, Conversation, ConversationConfig, ConversationView, FileRef, Message, Run, WorkDefaultPatch } from './conversation.js'
import type { ApprovalDecision, ChangeLines, EngineAdapter, EngineId, FollowUp } from './engine.js'
import type { Translate } from './i18n.js'
import type { Activity, Artifact, EngineContext, ItemActivity, MovePlace, OverviewReminder, Plan, PlanConfig, Progress, Reminder, UserMemory, WorkItem, WorkItemPatch, WorkspaceRecord, WorkspaceView } from './workspace.js'
import type { BackupInfo } from './backup.js'
import type { SearchResult } from './search.js'
import type { AppUsageEvent, ExportResult, UsageEntry, UsageRecord } from './usage.js'
import type { WorkItemStatus } from './status.js'

export const CORE_DB_FILENAME = 'cord.db'

export interface CoreDeps {
  appVersion: string
  dataDir: string
  now(): number
  newId(): string
  t: Translate
  engines: Readonly<Record<EngineId, EngineAdapter>>
  engineContext(): EngineContext[]
  mcpUrl: string | null
}

export interface McpReply {
  status: number
  body: unknown
}

export interface CoreChange {
  entity:
    | 'workspace'
    | 'work_item'
    | 'conversation'
    | 'message'
    | 'run'
    | 'reminder'
    | 'workspace_record'
    | 'memory'
    | 'settings'
    | 'plan'
    | 'activity'
    | 'usage'
  id: string | null
  conversationId?: string
  append?: { at: number; text: string }
}

export interface CoreApi {
  schemaVersion(): number
  onChange(listener: (change: CoreChange) => void): () => void
  close(): void

  getSettings(): AppSettings
  completeOnboarding(defaultFolder: string): AppSettings
  setUserName(name: string): AppSettings
  setUserAvatar(avatar: string | null): AppSettings
  setWorkDefault(engine: EngineId, patch: WorkDefaultPatch): AppSettings

  openAssistantConversation(defaults: ConversationConfig): Conversation
  getAssistantConversation(): Conversation | null
  updateConversationConfig(conversationId: string, patch: Partial<ConversationConfig>): Conversation
  getConversationView(conversationId: string): ConversationView
  getFileChange(runId: string, path: string): ChangeLines | null
  sendMessage(conversationId: string, text: string, refs?: FileRef[]): Message
  withdrawMessage(messageId: string): boolean
  stopRun(conversationId: string): Promise<void>
  retryRun(runId: string): Run
  startFollowUp(input: FollowUp): Run | null
  respondApproval(runId: string, requestId: string, decision: ApprovalDecision): Promise<void>
  idle(): Promise<void>

  handleMcp(token: string, body: unknown): Promise<McpReply>

  listWorkspaces(): WorkspaceView[]
  getWorkspace(workspaceId: string): WorkspaceView
  savePlanDraft(planId: string, draft: PlanConfig): Plan
  applyPlan(planId: string, config: PlanConfig): WorkspaceView
  createWorkspace(config: PlanConfig): WorkspaceView
  getWorkspaceConfig(workspaceId: string): PlanConfig
  updateWorkspace(workspaceId: string, config: PlanConfig, base?: PlanConfig): WorkspaceView
  moveWorkspace(workspaceId: string, targetId: string, place: MovePlace): void
  moveWorkItem(workItemId: string, targetId: string, place: MovePlace): void
  setWorkspacePinned(workspaceId: string, pinned: boolean): void
  setWorkspaceHidden(workspaceId: string, hidden: boolean): void
  deleteWorkspace(workspaceId: string): void
  listActivity(workspaceId: string): Activity[]

  openWorkItemConversation(workItemId: string): Conversation
  enterWorkItem(workItemId: string): Conversation
  updateWorkItem(workItemId: string, patch: WorkItemPatch, entry?: UsageEntry['edit']): WorkItem

  listItemActivity(): ItemActivity[]

  listProgress(workItemId: string): Progress[]
  writeProgress(workItemId: string, text: string): Progress
  setWorkItemStatus(workItemId: string, status: WorkItemStatus, entry?: UsageEntry['status']): WorkItem
  listArtifacts(workItemId: string): Artifact[]

  checkReminders(): void
  markReminderActed(reminderId: string): Reminder
  deliverWorkspace(workspaceId: string): WorkspaceView
  getOverviewReminder(workspaceId: string): OverviewReminder

  search(query: string): SearchResult

  recordUsage(event: AppUsageEvent): void
  listUsage(): UsageRecord[]
  exportUsageCsv(): string
  clearUsage(): void

  exportAll(parentDir: string): Promise<ExportResult>

  createBackup(): Promise<BackupInfo>

  getWorkspaceRecord(workspaceId: string): WorkspaceRecord
  setWorkspaceRecord(workspaceId: string, text: string, base?: string): WorkspaceRecord

  getCustomInstructions(): string
  setCustomInstructions(text: string): void
  getMemory(): UserMemory
  setMemory(text: string, base?: string): UserMemory
}

export type CreateCore = (deps: CoreDeps) => CoreApi
