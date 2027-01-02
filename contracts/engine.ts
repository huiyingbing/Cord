// What Cord expects from an agent engine: capabilities, input, streamed events, approvals and error kinds.

import { z } from 'zod'

export const EngineId = z.enum(['codex', 'claude_code'])
export type EngineId = z.infer<typeof EngineId>

export const EngineErrorKind = z.enum([
  'not_installed',
  'not_logged_in',
  'quota_exhausted',
  'network',
  'provider_error',
  'context_too_long',
  'session_in_use',
  'crashed'
])
export type EngineErrorKind = z.infer<typeof EngineErrorKind>

export const EngineOption = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional()
})
export type EngineOption = z.infer<typeof EngineOption>

export const EngineModel = EngineOption.extend({
  efforts: z.array(EngineOption).optional(),
  defaultEffort: z.string().min(1).nullable().optional()
})
export type EngineModel = z.infer<typeof EngineModel>

export const EngineCapabilities = z.object({
  engine: EngineId,
  canReadQuota: z.boolean(),
  canApproveMidTurn: z.boolean(),
  canSteer: z.boolean(),
  models: z.array(EngineModel),
  defaultModel: z.string().nullable(),
  approvalModes: z.array(EngineOption),
  defaultApprovalMode: z.string().min(1),
  efforts: z.array(EngineOption)
})
export type EngineCapabilities = z.infer<typeof EngineCapabilities>

export const APPROVAL_MODES = {
  codex: { modes: ['read_only', 'ask', 'auto_review'], fallback: 'ask' },
  claude_code: { modes: ['manual', 'acceptEdits', 'auto', 'plan'], fallback: 'manual' }
} as const satisfies Record<EngineId, { modes: readonly string[]; fallback: string }>

export const CordTool = z.enum(['web_search'])
export type CordTool = z.infer<typeof CordTool>

export const McpAccess = z.object({ url: z.string().url(), token: z.string().min(1) })
export type McpAccess = z.infer<typeof McpAccess>

export const EngineInput = z.object({
  runId: z.string().min(1),
  conversationId: z.string().min(1).nullable(),
  sessionId: z.string().min(1).nullable(),
  prompt: z.string(),
  followUp: z.boolean(),
  cordRules: z.string(),
  rulesUpdated: z.boolean(),
  cordInstructions: z.string(),
  handoff: z.string().nullable(),
  customInstructions: z.string(),
  memory: z.string(),
  workspaceRecord: z.string(),
  model: z.string().min(1),
  effort: z.string().min(1).nullable(),
  folders: z.array(z.string().min(1)),
  allowedTools: z.array(CordTool),
  approvalMode: z.string().min(1),
  mcp: McpAccess.nullable()
})
export type EngineInput = z.infer<typeof EngineInput>

export const MAX_CHANGE_LINES = 2000

export const ChangeLines = z.object({
  lines: z.array(z.string().min(1)),
  omitted: z.number().int().nonnegative()
})
export type ChangeLines = z.infer<typeof ChangeLines>

export const FileChange = ChangeLines.extend({
  path: z.string().min(1),
  from: z.string().min(1).nullable(),
  kind: z.enum(['edit', 'add', 'delete']),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative()
})
export type FileChange = z.infer<typeof FileChange>

export const Step = z.object({
  text: z.string().min(1),
  status: z.enum(['pending', 'in_progress', 'done'])
})
export type Step = z.infer<typeof Step>

export const ApprovalRequest = z.object({
  requestId: z.string().min(1),
  kind: z.enum(['file_change', 'command', 'folder_access', 'plan', 'other']),
  summary: z.string(),
  paths: z.array(z.string()),
  command: z.string().nullable(),
  again: z.boolean().optional(),
  approvalMode: z.string().min(1).optional(),
  locked: z.boolean().optional(),
  changes: z.array(FileChange).optional()
})
export type ApprovalRequest = z.infer<typeof ApprovalRequest>

export const QuotaWindow = z.object({
  kind: z.enum(['five_hour', 'weekly', 'other']),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.number().nullable()
})
export type QuotaWindow = z.infer<typeof QuotaWindow>

export const EngineEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session'), sessionId: z.string().min(1) }),
  z.object({ type: z.literal('text_delta'), text: z.string() }),
  z.object({ type: z.literal('tool_start'), toolCallId: z.string(), name: z.string(), summary: z.string() }),
  z.object({ type: z.literal('tool_end'), toolCallId: z.string(), ok: z.boolean() }),
  z.object({ type: z.literal('file_changes'), changes: z.array(FileChange).min(1) }),
  z.object({ type: z.literal('steps'), steps: z.array(Step) }),
  z.object({ type: z.literal('approval_request'), request: ApprovalRequest }),
  z.object({ type: z.literal('usage'), inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }),
  z.object({ type: z.literal('rate_limit'), windows: z.array(QuotaWindow) }),
  z.object({ type: z.literal('turn_end'), reason: z.enum(['completed', 'stopped']) }),
  z.object({ type: z.literal('error'), kind: EngineErrorKind, message: z.string() }),
  z.object({ type: z.literal('session_lost') }),
  z.object({ type: z.literal('compacted') })
])
export type EngineEvent = z.infer<typeof EngineEvent>

export const RunningCommand = z.object({
  id: z.string().min(1),
  engine: EngineId,
  conversationId: z.string().min(1),
  name: z.string().min(1).nullable(),
  command: z.string(),
  startedAt: z.number()
})
export type RunningCommand = z.infer<typeof RunningCommand>

export const FollowUp = z.object({
  engine: EngineId,
  conversationId: z.string().min(1),
  sessionId: z.string().min(1),
  commands: z.array(z.string().min(1))
})
export type FollowUp = z.infer<typeof FollowUp>

export type ApprovalDecision = 'approve' | 'deny'

export interface EngineRun {
  readonly events: AsyncIterable<EngineEvent>
  stop(): Promise<void>
  respondApproval(requestId: string, decision: ApprovalDecision): Promise<void>
  setApprovalMode(mode: string): void
  steer?(text: string): Promise<void>
}

export interface EngineAdapter {
  readonly id: EngineId
  capabilities(): Promise<EngineCapabilities>
  start(input: EngineInput): EngineRun
}
