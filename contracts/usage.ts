import { z } from 'zod'
import { EngineErrorKind, EngineId } from './engine.js'
import { WorkItemStatus } from './status.js'

const count = z.number().int().nonnegative()
const seconds = z.number().nonnegative()

export const AppUsageEvent = z.discriminatedUnion('event', [
  z.strictObject({ event: z.literal('app_open') }),
  z.strictObject({ event: z.literal('onboarding_step'), engine: EngineId.nullable(), step: z.enum(['detect', 'install', 'login', 'model']), ok: z.boolean(), seconds }),
  z.strictObject({ event: z.literal('engine_connected'), engine: EngineId, first: z.boolean(), seconds })
])
export type AppUsageEvent = z.infer<typeof AppUsageEvent>

export const StatusEntry = z.enum(['summary', 'board'])
export const EditEntry = z.enum(['session', 'info', 'list'])
export type UsageEntry = { status: z.infer<typeof StatusEntry>; edit: z.infer<typeof EditEntry> }

export const UsageEvent = z.discriminatedUnion('event', [
  z.strictObject({ event: z.literal('app_open'), hoursSinceLast: z.number().nonnegative().nullable() }),
  AppUsageEvent.options[1],
  AppUsageEvent.options[2],
  z.strictObject({ event: z.literal('plan_proposed'), planId: z.string().min(1), items: count }),
  z.strictObject({ event: z.literal('plan_confirmed'), planId: z.string().min(1), proposed: count, added: count, removed: count, changed: count }),
  z.strictObject({ event: z.literal('workspace_created'), items: count, deadlineDays: z.number().int().nullable() }),
  z.strictObject({ event: z.literal('workspace_delivered'), items: count, days: count, activeDays: count }),
  z.strictObject({ event: z.literal('session_opened'), first: z.boolean(), introduced: z.boolean(), upstream: z.boolean() }),
  z.strictObject({ event: z.literal('work_item_status_changed'), from: WorkItemStatus, to: WorkItemStatus, entry: StatusEntry.nullable() }),
  z.strictObject({ event: z.literal('record_corrected') }),
  z.strictObject({
    event: z.literal('work_item_edited'),
    fields: z.array(z.enum(['title', 'description', 'engine', 'model', 'start', 'due', 'priority', 'dependsOn'])),
    entry: EditEntry.nullable()
  }),
  z.strictObject({ event: z.literal('progress_updated'), by: z.enum(['agent', 'assistant']) }),
  z.strictObject({ event: z.literal('assistant_spoke_in_session'), when: z.enum(['intro', 'coordinate', 'remind']) }),
  z.strictObject({ event: z.literal('reminder_action'), kind: z.enum(['due', 'next', 'deliver']) }),
  z.strictObject({ event: z.literal('engine_error'), engine: EngineId, kind: EngineErrorKind, interrupted: z.boolean() }),
  z.strictObject({ event: z.literal('output_exported'), kind: z.literal('all') })
])
export type UsageEvent = z.infer<typeof UsageEvent>

export const UsageRecord = z.object({
  id: z.string().min(1),
  at: z.number(),
  installId: z.string().min(1),
  appVersion: z.string().min(1),
  workspaceId: z.string().min(1).nullable(),
  workItemId: z.string().min(1).nullable(),
  data: UsageEvent
})
export type UsageRecord = z.infer<typeof UsageRecord>

export const ExportResult = z.object({
  path: z.string().min(1),
  files: z.number().int().nonnegative(),
  missing: z.array(z.string().min(1))
})
export type ExportResult = z.infer<typeof ExportResult>
