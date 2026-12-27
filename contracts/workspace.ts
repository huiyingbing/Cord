// Workspaces, work items, plans, progress and artifacts.

import { z } from 'zod'
import { EngineId, EngineOption, QuotaWindow } from './engine.js'
import { WorkItemStatus, WorkspaceStatus } from './status.js'

export const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
export type LocalDate = z.infer<typeof LocalDate>

export const Priority = z.enum(['high', 'medium', 'low'])
export type Priority = z.infer<typeof Priority>

export const PlanItem = z.object({
  key: z.string().min(1),
  title: z.string(),
  description: z.string(),
  engine: EngineId,
  model: z.string().min(1),
  start: LocalDate.nullable(),
  due: LocalDate.nullable(),
  priority: Priority,
  dependsOn: z.array(z.string().min(1))
})
export type PlanItem = z.infer<typeof PlanItem>

export const PlanConfig = z.object({
  name: z.string(),
  folder: z.string().min(1),
  goal: z.string(),
  deliverTo: z.string(),
  format: z.string(),
  items: z.array(PlanItem)
})
export type PlanConfig = z.infer<typeof PlanConfig>

export function workspaceNameKey(name: string): string {
  return name.normalize('NFC').trim().toLowerCase().replace(/[/:]/g, '-')
}

function folderKey(path: string): string {
  return path.normalize('NFC').toLowerCase().replace(/\/+$/, '')
}

export function freeFolder(folder: string, used: readonly string[]): string {
  const taken = new Set(used.map(folderKey))
  let free = folder
  for (let n = 2; taken.has(folderKey(free)); n++) free = `${folder} ${n}`
  return free
}

export function autoFolder(base: string, name: string, used: readonly string[]): string {
  const segment = name.trim().replace(/[/:]/g, '-')
  if (!segment) return base
  return freeFolder(`${base.replace(/\/+$/, '')}/${segment === '.' || segment === '..' ? '-' : segment}`, used)
}

export const Plan = z.object({
  id: z.string().min(1),
  conversationId: z.string().min(1),
  runId: z.string().min(1),
  workspaceId: z.string().min(1).nullable(),
  proposed: PlanConfig,
  draft: PlanConfig,
  status: z.enum(['open', 'applied', 'expired']),
  createdAt: z.number(),
  appliedAt: z.number().nullable()
})
export type Plan = z.infer<typeof Plan>

export const MovePlace = z.enum(['before', 'after'])
export type MovePlace = z.infer<typeof MovePlace>

export const Workspace = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  folder: z.string().min(1),
  goal: z.string(),
  deliverTo: z.string(),
  format: z.string(),
  deadline: LocalDate.nullable(),
  status: WorkspaceStatus,
  pinned: z.boolean(),
  hidden: z.boolean(),
  createdAt: z.number(),
  deliveredAt: z.number().nullable()
})
export type Workspace = z.infer<typeof Workspace>

export const WorkItem = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  title: z.string().min(1),
  description: z.string(),
  position: z.number().int().nonnegative(),
  engine: EngineId,
  model: z.string().min(1),
  effort: z.string().min(1).nullable(),
  start: LocalDate.nullable(),
  due: LocalDate.nullable(),
  priority: Priority,
  dependsOn: z.array(z.string().min(1)),
  status: WorkItemStatus,
  createdAt: z.number()
})
export type WorkItem = z.infer<typeof WorkItem>

export const WorkItemPatch = z
  .object({
    title: z.string(),
    description: z.string(),
    engine: EngineId,
    model: z.string().min(1),
    priority: Priority,
    start: LocalDate.nullable(),
    due: LocalDate.nullable(),
    dependsOn: z.array(z.string().min(1))
  })
  .partial()
export type WorkItemPatch = z.infer<typeof WorkItemPatch>

export const WorkspaceRecord = z.object({
  workspaceId: z.string().min(1),
  text: z.string(),
  updatedAt: z.number().nullable()
})
export type WorkspaceRecord = z.infer<typeof WorkspaceRecord>

export const Progress = z.object({
  id: z.string().min(1),
  workItemId: z.string().min(1),
  text: z.string().min(1),
  author: z.enum(['user', 'assistant', 'codex', 'claude_code']),
  sourceMessageId: z.string().min(1).nullable(),
  createdAt: z.number()
})
export type Progress = z.infer<typeof Progress>

export const Artifact = z.object({
  id: z.string().min(1),
  workItemId: z.string().min(1),
  runId: z.string().min(1).nullable(),
  name: z.string().min(1),
  path: z.string().min(1),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type Artifact = z.infer<typeof Artifact>

export const SentQuestion = z.object({
  id: z.string().min(1),
  workItemId: z.string().min(1),
  runId: z.string().min(1),
  text: z.string().min(1),
  createdAt: z.number(),
  enteredAt: z.number().nullable()
})
export type SentQuestion = z.infer<typeof SentQuestion>

export const ItemActivity = z.object({
  workItemId: z.string().min(1),
  running: z.boolean(),
  waiting: z.boolean(),
  news: z.number().int().nonnegative()
})
export type ItemActivity = z.infer<typeof ItemActivity>

export const WorkspaceView = z.object({ workspace: Workspace, items: z.array(WorkItem), nextItemId: z.string().min(1).nullable() })
export type WorkspaceView = z.infer<typeof WorkspaceView>

export const Activity = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  workItemId: z.string().min(1).nullable(),
  actor: z.enum(['user', 'assistant', 'codex', 'claude_code']),
  text: z.string(),
  createdAt: z.number()
})
export type Activity = z.infer<typeof Activity>

export const Reminder = z.object({
  id: z.string().min(1),
  kind: z.enum(['due', 'next', 'deliver']),
  workspaceId: z.string().min(1),
  workItemId: z.string().min(1).nullable(),
  messageId: z.string().min(1),
  createdAt: z.number(),
  actedAt: z.number().nullable()
})
export type Reminder = z.infer<typeof Reminder>

export const OverviewReminder = z.object({
  workspaceId: z.string().min(1),
  text: z.string().min(1),
  action: z
    .discriminatedUnion('kind', [z.object({ kind: z.literal('open_item'), workItemId: z.string().min(1) }), z.object({ kind: z.literal('deliver') })])
    .nullable()
})
export type OverviewReminder = z.infer<typeof OverviewReminder>

export const UserMemory = z.object({ text: z.string(), updatedAt: z.number().nullable() })
export type UserMemory = z.infer<typeof UserMemory>

export const EngineContext = z.object({
  engine: EngineId,
  available: z.boolean(),
  models: z.array(EngineOption),
  defaultModel: z.string().nullable(),
  quota: z.array(QuotaWindow).nullable(),
  approvalModes: z.array(EngineOption),
  defaultApprovalMode: z.string().nullable()
})
export type EngineContext = z.infer<typeof EngineContext>
