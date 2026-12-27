// Conversations, messages, runs and file references.

import { z } from 'zod'
import { ApprovalRequest, EngineErrorKind, EngineId, FileChange, Step } from './engine.js'
import { Artifact, Plan, Reminder, SentQuestion } from './workspace.js'

export const MAX_MESSAGE_CHARS = 50_000

export function countChars(text: string): number {
  return Array.from(text.trim()).length
}

export const ConversationConfig = z.object({
  engine: EngineId,
  model: z.string().min(1),
  effort: z.string().min(1).nullable(),
  approvalMode: z.string().min(1)
})
export type ConversationConfig = z.infer<typeof ConversationConfig>

export const ConversationKind = z.enum(['assistant', 'work_item'])
export type ConversationKind = z.infer<typeof ConversationKind>

export const Conversation = z.object({
  id: z.string().min(1),
  kind: ConversationKind,
  workItemId: z.string().min(1).nullable(),
  config: ConversationConfig,
  createdAt: z.number()
})
export type Conversation = z.infer<typeof Conversation>

export const RunStatus = z.enum(['running', 'stopping', 'stopped', 'completed', 'failed', 'interrupted'])
export type RunStatus = z.infer<typeof RunStatus>

export const Run = z.object({
  id: z.string().min(1),
  conversationId: z.string().min(1),
  engine: EngineId,
  model: z.string().min(1),
  approvalMode: z.string().min(1),
  attempt: z.number().int().positive(),
  status: RunStatus,
  errorKind: EngineErrorKind.nullable(),
  userMessageIds: z.array(z.string().min(1)),
  replyMessageId: z.string().min(1),
  startedAt: z.number(),
  endedAt: z.number().nullable()
})
export type Run = z.infer<typeof Run>

export const FileRef = z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive(), path: z.string().min(1) })
export type FileRef = z.infer<typeof FileRef>

export const Message = z.discriminatedUnion('author', [
  z.object({
    author: z.literal('user'),
    id: z.string().min(1),
    conversationId: z.string().min(1),
    text: z.string(),
    files: z.array(z.string()),
    refs: z.array(FileRef),
    delivery: z.enum(['queued', 'sent']),
    createdAt: z.number()
  }),
  z.object({
    author: z.literal('agent'),
    id: z.string().min(1),
    conversationId: z.string().min(1),
    engine: EngineId,
    runId: z.string().min(1),
    text: z.string(),
    createdAt: z.number()
  }),
  z.object({
    author: z.literal('assistant'),
    id: z.string().min(1),
    conversationId: z.string().min(1),
    text: z.string(),
    signedOut: EngineId.optional(),
    createdAt: z.number()
  }),
  z.object({
    author: z.literal('note'),
    id: z.string().min(1),
    conversationId: z.string().min(1),
    kind: z.enum(['joined', 'event']),
    text: z.string(),
    createdAt: z.number()
  })
])
export type Message = z.infer<typeof Message>

export const RunTool = z.object({
  runId: z.string().min(1),
  toolCallId: z.string().min(1),
  name: z.string(),
  summary: z.string(),
  status: z.enum(['running', 'ok', 'failed'])
})
export type RunTool = z.infer<typeof RunTool>

export const ChangedFile = FileChange.omit({ lines: true, omitted: true }).extend({ runId: z.string().min(1) })
export type ChangedFile = z.infer<typeof ChangedFile>

export const PendingApproval = z.object({
  runId: z.string().min(1),
  request: ApprovalRequest
})
export type PendingApproval = z.infer<typeof PendingApproval>

export const ConversationView = z.object({
  conversation: Conversation,
  messages: z.array(Message),
  runs: z.array(Run),
  tools: z.array(RunTool),
  changedFiles: z.array(ChangedFile),
  steps: z.array(Step),
  pendingApprovals: z.array(PendingApproval),
  plans: z.array(Plan),
  artifacts: z.array(Artifact),
  sentQuestions: z.array(SentQuestion),
  reminders: z.array(Reminder)
})
export type ConversationView = z.infer<typeof ConversationView>

const workDefaultFields = {
  model: z.string().min(1),
  effort: z.string().min(1).nullable(),
  approvalMode: z.string().min(1).nullable()
}
export const WorkDefault = z.object({ ...workDefaultFields, approvalMode: workDefaultFields.approvalMode.default(null) })
export type WorkDefault = z.infer<typeof WorkDefault>
export const WorkDefaultPatch = z.object(workDefaultFields).partial()
export type WorkDefaultPatch = z.infer<typeof WorkDefaultPatch>

export const WorkDefaults = z.object({ codex: WorkDefault, claude_code: WorkDefault })
export type WorkDefaults = z.infer<typeof WorkDefaults>

export const INITIAL_WORK_DEFAULTS: WorkDefaults = {
  codex: { model: 'gpt-6.2-astra', effort: 'high', approvalMode: null },
  claude_code: { model: 'opus', effort: 'high', approvalMode: null }
}

export function resolveWorkDefault(saved: WorkDefault, models: { id: string }[], engineDefault: string | null): WorkDefault {
  if (models.length === 0 || models.some((m) => m.id === saved.model)) return saved
  return { ...saved, model: engineDefault ?? models[0]!.id, effort: null }
}

export function resolveWorkApproval(saved: string | null, modes: { id: string }[], engineDefault: string | null): string | null {
  return saved !== null && (modes.length === 0 || modes.some((m) => m.id === saved)) ? saved : engineDefault
}

export const UserAvatar = z
  .string()
  .max(400_000)
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/)
export type UserAvatar = z.infer<typeof UserAvatar>

export const AppSettings = z.object({
  onboardingDone: z.boolean(),
  defaultFolder: z.string().min(1).nullable(),
  userName: z.string(),
  avatar: UserAvatar.nullable(),
  workDefaults: WorkDefaults
})
export type AppSettings = z.infer<typeof AppSettings>
