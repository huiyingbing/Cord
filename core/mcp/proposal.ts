import { z } from 'zod'
import type { WorkDefaults } from '../../contracts/conversation.js'
import type { CoreDeps } from '../../contracts/core.js'
import { EngineId } from '../../contracts/engine.js'
import { autoFolder, Priority, type EngineContext, type PlanConfig } from '../../contracts/workspace.js'
import { localDate } from '../assistant/instructions.js'

export const nonBlank = z.string().min(1).regex(/\S/, 'Include at least one non-whitespace character.').trim()
export const recordSentence = nonBlank.describe('One sentence entirely in the language of your reply this turn, keeping names and filenames verbatim.')

const proposedItem = z.strictObject({
  due: z.iso.date().optional(),
  title: nonBlank,
  description: z.string().default(''),
  engine: EngineId,
  model: nonBlank.optional().describe('Keep the draft model unless changed by the user. For new items supply model only if explicitly requested.'),
  priority: Priority.default('medium'),
  dependsOn: z.array(z.int().positive()).default([])
    .describe('One-based indices in this request’s items only. No self references or cycles.')
})

export const proposal = z.strictObject({
  replaces: nonBlank.optional().describe('The planId of the pending new Workspace card to replace.'),
  record: z.array(recordSentence).optional().describe('New Workspace only. Omit signatures.'),
  workspaceId: z.string().min(1).optional().describe('Only for adding items to an existing workspace.'),
  name: z.string().trim().optional().describe('Required for a new workspace.'),
  goal: z.string().default(''),
  deliverTo: z.string().default(''),
  format: z.string().default(''),
  deadline: z.iso.date().nullish(),
  items: z.array(proposedItem).min(1)
}).superRefine(({ workspaceId, name, items, record, replaces }, ctx) => {
  if (workspaceId && replaces !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['replaces'], message: 'Omit replaces when using workspaceId.' })
  }
  if (workspaceId && record !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['record'], message: 'Omit record and use add_to_record with workspaceId.' })
  }
  if (!workspaceId && !name) {
    ctx.addIssue({ code: 'custom', path: ['name'], message: 'Provide a name for the new workspace.' })
  }
  items.forEach((item, i) => {
    if (item.dependsOn.some(index => index > items.length || index === i + 1)) {
      ctx.addIssue({
        code: 'custom', path: ['items', i, 'dependsOn'],
        message: 'Use the 1-based index of a different item in this request.'
      })
    }
  })
})

export type Proposal = z.infer<typeof proposal>

export function buildProposal(
  deps: CoreDeps, input: Proposal, existing: PlanConfig | null, now: number,
  { engines, defaults, defaultFolder, usedFolders }:
    { engines: EngineContext[]; defaults: WorkDefaults; defaultFolder: string | null; usedFolders: string[] }
): PlanConfig {
  const start = localDate(new Date(now))
  const available = engines.filter(context => context.available)
  const keys = input.items.map(() => deps.newId())
  const items = input.items.map((item, i) => {
    const engine = available.find(context => context.engine === item.engine) ?? available[0]
    const engineId = engine?.engine ?? item.engine
    const model = engineId === item.engine && item.model &&
      (!engine?.models.length || engine.models.some(option => option.id === item.model))
      ? item.model : defaults[engineId].model
    return {
      ...item, key: keys[i]!, engine: engineId, model, start, due: item.due ?? input.deadline ?? null,
      dependsOn: item.dependsOn.map(index => keys[index - 1]!)
    }
  })
  if (existing) return { ...existing, items: [...existing.items, ...items] }
  if (!defaultFolder) throw new Error('CORE_NO_DEFAULT_FOLDER')
  const { name, goal, deliverTo, format } = input
  if (!name) throw new Error('CORE_PLAN_INCOMPLETE')
  return {
    name, goal, deliverTo, format, items,
    folder: autoFolder(defaultFolder, name, usedFolders)
  }
}
