// MCP tools that let agents record progress, notes, dates and files. Each run gets its own token.

import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { countChars, type Run } from '../../contracts/conversation.js'
import type { CoreApi, McpReply } from '../../contracts/core.js'
import { WorkItemStatus } from '../../contracts/status.js'
import { Step, type EngineId, type McpAccess } from '../../contracts/engine.js'
import {
  assistantDueDescription, readWorkspaceDescription, findItemsDescription, searchHistoryDescription, readMessagesDescription,
  assistantRecordDescription, recordDescription, dueDescription, artifactDescription, askUserDescription, handToAssistantDescription, progressDescription,
  proposePlanDescription, assistantRememberDescription, itemRememberDescription, sendQuestionDescription, stepsDescription
} from '../assistant/instructions.js'
import {
  MAX_HANDOFF_DETAILS_CHARS, MAX_PROGRESS_CHARS, MAX_PROGRESS_WORDS, MAX_SHORT_TEXT_CHARS, MAX_STEPS, withinShortTextLimit
} from '../assistant/limits.js'
import type { createHistoryLookup } from '../data/history.js'
import { advanceRead, type LookupTarget, type ReadVersions, type Version } from '../db/session-context.js'
import type { createWorkspaceLookup } from '../db/workspace-lookup.js'
import { PlanHasWorkspaceError } from '../db/plan-replacement.js'
import { nonBlank, proposal, type Proposal, recordSentence } from './proposal.js'

export function createMcpAccess(url: string | null): McpAccess | null {
  return url === null ? null : { url, token: randomBytes(32).toString('base64url') }
}

const request = z.object({
  jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.number()]).optional(),
  method: z.string(), params: z.unknown().optional()
})
const initialize = z.object({ protocolVersion: z.string().min(1) })
const call = z.object({ name: z.string(), arguments: z.unknown() })
const sentence = z.strictObject({ text: nonBlank })
export const stepList = z.array(Step.extend({
  text: nonBlank.refine(withinShortTextLimit, `Shorten each step to at most ${MAX_SHORT_TEXT_CHARS} characters.`)
}).strict()).max(MAX_STEPS).refine(steps => steps.filter(step => step.status === 'in_progress').length <= 1,
  'Mark at most one step as in_progress.')
const updateSteps = z.strictObject({ steps: stepList.min(1) })
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u
export const progress = z.strictObject({
  text: nonBlank.refine(text => {
    if (cjk.test(text)) return Array.from(text.replace(/\s/g, '')).length <= MAX_PROGRESS_CHARS
    return text.split(/\s+/).length <= MAX_PROGRESS_WORDS
  }, `Shorten to ${MAX_PROGRESS_CHARS} non-whitespace characters for Chinese, Japanese or Korean, or ${MAX_PROGRESS_WORDS} words otherwise. Call update_progress again.`)
})
const artifact = z.strictObject({ path: z.string().min(1).regex(/^[^\0]+$/, 'Provide a file path without null bytes.') })
const question = z.strictObject({ question: nonBlank })
const sentQuestion = question.extend({ workItemId: z.string().min(1) })
const handoff = z.strictObject({
  topic: nonBlank.refine(withinShortTextLimit, `Shorten the topic to at most ${MAX_SHORT_TEXT_CHARS} characters.`),
  details: nonBlank.refine(text => countChars(text) <= MAX_HANDOFF_DETAILS_CHARS,
    `Shorten the details to at most ${MAX_HANDOFF_DETAILS_CHARS} characters.`)
})
export type HandoffRequest = z.infer<typeof handoff>

function tool(name: string, description: string, schema: z.ZodType) {
  return { name, description, inputSchema: z.toJSONSchema(schema, { io: 'input' }) }
}

const itemRecord = z.strictObject({ text: recordSentence })
const assistantRecord = itemRecord.extend({ workspaceId: nonBlank.optional(), planId: nonBlank.optional() })
  .refine(({ workspaceId, planId }) => (workspaceId === undefined) !== (planId === undefined),
    'Provide exactly one of workspaceId or planId.')
const readWorkspace = z.strictObject({
  workspaceId: nonBlank.optional(), planId: nonBlank.optional(), part: z.int().positive().optional()
}).refine(({ workspaceId, planId }) => (workspaceId === undefined) !== (planId === undefined),
  'Provide exactly one of workspaceId or planId.')
const findItems = z.strictObject({
  status: WorkItemStatus.optional(), dueFrom: z.iso.date().optional(), dueTo: z.iso.date().optional()
})
const searchHistory = z.strictObject({ query: nonBlank, workspaceId: nonBlank.optional() })
const neighbors = z.int().min(0).max(20).optional()
const readMessages = z.strictObject({ messageId: nonBlank, before: neighbors, after: neighbors })
const dueDate = z.strictObject({ workItemId: nonBlank, due: z.iso.date().nullable() })
const dueTool = tool('set_due_date', dueDescription, dueDate)
const stepsTool = tool('update_steps', stepsDescription, updateSteps)
const assistantTools = [
  {
    name: 'propose_plan',
    description: proposePlanDescription,
    inputSchema: {
      ...z.toJSONSchema(proposal, { io: 'input' }),
      anyOf: [{ required: ['workspaceId'] }, { required: ['name'], properties: { name: { pattern: '\\S' } } }]
    }
  },
  {
    name: 'read_workspace',
    description: readWorkspaceDescription,
    inputSchema: {
      ...z.toJSONSchema(readWorkspace, { io: 'input' }),
      oneOf: [{ required: ['workspaceId'] }, { required: ['planId'] }]
    }
  },
  tool('find_work_items', findItemsDescription, findItems),
  tool('search_history', searchHistoryDescription, searchHistory),
  tool('read_messages', readMessagesDescription, readMessages),
  tool('remember_user', assistantRememberDescription, sentence), tool('set_due_date', assistantDueDescription, dueDate), stepsTool,
  tool('add_to_record', assistantRecordDescription, assistantRecord),
  tool('send_to_work_item', sendQuestionDescription, sentQuestion)
]
const itemTools = [
  dueTool, stepsTool,
  tool('add_to_record', recordDescription, itemRecord),
  tool('remember_user', itemRememberDescription, sentence),
  tool('update_progress', progressDescription, progress),
  tool('submit_artifact', artifactDescription, artifact),
  tool('hand_to_assistant', handToAssistantDescription, handoff),
  tool('ask_user', askUserDescription, question)
]

interface McpRun {
  run: Run
  reads: ReadVersions
  workspaceId: string | null
  workItemId: string | null
}

interface Actions extends ReturnType<typeof createWorkspaceLookup>, ReturnType<typeof createHistoryLookup> {
  getRun(token: string): McpRun | undefined
  propose(run: Run, input: Proposal): { planId: string; seen?: Version; inherited?: Version }
  remember(text: string, author: 'assistant' | EngineId): void
  addToRecord(target: LookupTarget, text: string, author: 'assistant' | EngineId, itemId: string | null):
    (Version & { before: number }) | undefined
  setDueDate(id: string, due: string | null, scope: string | null, actor: 'assistant' | EngineId): {
    changed: boolean; start?: string; change?: Version & { before: number }
  }
  updateProgress(run: Run, workItemId: string, text: string): void
  updateSteps(run: Run, steps: Step[]): void
  submitArtifact(run: Run, workItemId: string, path: string): void
  askUser(run: Run, question: string): void
  sendQuestion(run: Run, workItemId: string, question: string): void
  handToAssistant(run: Run, workItemId: string, input: HandoffRequest): void
}

function toolResult(text: string, isError = false) {
  return { content: [{ type: 'text', text }], isError }
}

function invalid(error: z.ZodError) {
  const issue = error.issues[0]!
  return toolResult(`Correct ${issue.path.join('.') || 'arguments'} and retry. ${issue.message}`, true)
}

async function callTool(actions: Actions, { run, reads, workspaceId, workItemId }: McpRun, params: unknown, active: () => boolean) {
  const parsed = call.safeParse(params)
  if (!parsed.success) return invalid(parsed.error)
  const { name, arguments: args } = parsed.data
  try {
    if (name === 'read_workspace' && workItemId === null) {
      const input = readWorkspace.safeParse(args)
      if (!input.success) return invalid(input.error)
      const { workspaceId: id, planId, part = 1 } = input.data
      const { text, seen } = actions.readWorkspace(planId === undefined ? { workspaceId: id! } : { planId }, part)
      if (part === 1) reads.set(seen.key, seen.version)
      return toolResult(text)
    }
    if (name === 'find_work_items' && workItemId === null) {
      const input = findItems.safeParse(args)
      if (!input.success) return invalid(input.error)
      return toolResult(actions.findItems(input.data))
    }
    if (name === 'search_history' && workItemId === null) {
      const input = searchHistory.safeParse(args)
      if (!input.success) return invalid(input.error)
      const text = await actions.searchHistory(run.id, active, input.data.query, input.data.workspaceId)
      if (text === undefined || !active()) return
      return toolResult(text)
    }
    if (name === 'read_messages' && workItemId === null) {
      const input = readMessages.safeParse(args)
      if (!input.success) return invalid(input.error)
      const { messageId, before, after } = input.data
      return toolResult(actions.readMessages(run.id, messageId, before, after))
    }
    if (name === 'update_steps') {
      const input = updateSteps.safeParse(args)
      if (!input.success) return invalid(input.error)
      actions.updateSteps(run, input.data.steps)
      return toolResult('Steps updated.')
    }
    if (name === 'hand_to_assistant' && workItemId !== null) {
      const input = handoff.safeParse(args)
      if (!input.success) return invalid(input.error)
      actions.handToAssistant(run, workItemId, input.data)
      return toolResult('Transferred. Say in one sentence that Assistant will handle this topic in the main conversation. Do not elaborate on it here.')
    }
    if (name === 'update_progress' && workItemId !== null) {
      const entry = progress.safeParse(args)
      if (!entry.success) return invalid(entry.error)
      actions.updateProgress(run, workItemId, entry.data.text)
      return toolResult('Progress recorded.')
    }
    if (name === 'submit_artifact' && workItemId !== null) {
      const file = artifact.safeParse(args)
      if (!file.success) return invalid(file.error)
      actions.submitArtifact(run, workItemId, file.data.path)
      return toolResult('File registered.')
    }
    if (name === 'ask_user' && workItemId !== null) {
      const input = question.safeParse(args)
      if (!input.success) return invalid(input.error)
      actions.askUser(run, input.data.question)
      return toolResult('Question saved. This turn has ended.')
    }
    if (name === 'send_to_work_item' && workItemId === null) {
      const input = sentQuestion.safeParse(args)
      if (!input.success) return invalid(input.error)
      actions.sendQuestion(run, input.data.workItemId, input.data.question)
      return toolResult('Question saved. Tell the user to click Enter to continue in the work item.')
    }
    if (name === 'add_to_record') {
      if (workspaceId === null) {
        const input = assistantRecord.safeParse(args)
        if (!input.success) return invalid(input.error)
        const { planId, workspaceId: id, text } = input.data
        const change = actions.addToRecord(planId === undefined ? { workspaceId: id! } : { planId }, text, 'assistant', null)
        advanceRead(reads, change)
        if (planId !== undefined) return toolResult('Record updated.')
      } else {
        const input = itemRecord.safeParse(args)
        if (!input.success) return invalid(input.error)
        actions.addToRecord({ workspaceId }, input.data.text, run.engine, workItemId)
      }
      return toolResult('Workspace record updated.')
    }
    if (name === 'set_due_date') {
      const input = dueDate.safeParse(args)
      if (!input.success) return invalid(input.error)
      const { workItemId: target, due } = input.data
      const result = actions.setDueDate(target, due, workspaceId, workspaceId === null ? 'assistant' : run.engine)
      advanceRead(reads, result.change)
      if (result.start) {
        return toolResult(`Tell the user the due date was not changed because the start date is ${result.start}.`, true)
      }
      return toolResult(result.changed ? 'Due date updated.' : 'No change. The due date is already the same.')
    }
    if (name === 'remember_user') {
      const note = sentence.safeParse(args)
      if (!note.success) return invalid(note.error)
      actions.remember(note.data.text, workspaceId === null ? 'assistant' : run.engine)
      return toolResult('Note appended.')
    }
    if (name === 'propose_plan' && workspaceId === null) {
      const plan = proposal.safeParse(args)
      if (!plan.success) return invalid(plan.error)
      const { planId, seen, inherited } = actions.propose(run, plan.data)
      if (seen && (!inherited || reads.get(inherited.key) === inherited.version)) reads.set(seen.key, seen.version)
      if (!plan.data.workspaceId) return toolResult(`Proposal saved. planId: ${planId}. The user must confirm the configuration.`)
      return toolResult('Proposal saved. The user must confirm the configuration.')
    }
    return toolResult('Unknown tool. Use tools/list to select an available tool.', true)
  } catch (error) {
    if (name === 'submit_artifact' && error instanceof Error && 'code' in error) {
      switch (error.code) {
        case 'ENOENT':
        case 'ENOTDIR': return toolResult('The file or its folder does not exist. Check the path.', true)
        case 'ELOOP': return toolResult('The file path contains a symlink loop.', true)
        case 'EACCES':
        case 'EPERM': return toolResult('The file or its folder is inaccessible.', true)
      }
    }
    if (error instanceof PlanHasWorkspaceError) {
      return toolResult(error.workspaceId === null
        ? 'The Workspace was deleted. Propose a new card without replaces.'
        : `This card already belongs to a Workspace. Use workspaceId ${JSON.stringify(error.workspaceId)} instead of replaces and send only new items.`, true)
    }
    switch (error instanceof Error && error.message) {
      case 'CORE_NO_ASSISTANT':
        return toolResult('No Assistant conversation exists yet. Ask the user to raise the topic in the main conversation.', true)
      case 'CORE_ARTIFACT_OUTSIDE':
        return toolResult('The resolved file path is outside the Workspace folder.', true)
      case 'CORE_ARTIFACT_NOT_FILE':
        return toolResult('Provide a regular file, not a directory or special file.', true)
      case 'CORE_QUESTION_TARGET_UNAVAILABLE':
        return toolResult('Unknown or already entered work item. Choose an existing workItemId with entered=false.', true)
      case 'CORE_START_AFTER_DUE':
        return toolResult('A due date precedes today. Confirm the date with the user before retrying.', true)
      case 'CORE_WORK_ITEM_NOT_FOUND':
        return toolResult('Choose an existing workItemId within your scope.', true)
      case 'CORE_MESSAGE_NOT_FOUND':
        return toolResult('Message unavailable. Use a messageId returned by search_history.', true)
      case 'CORE_INVALID_PART':
        return toolResult('No such part. Start at part 1 and check the total before requesting another part.', true)
      case 'CORE_PLAN_NOT_FOUND':
        return toolResult('Unknown or deleted target. Check the planId before retrying.', true)
      case 'CORE_WORKSPACE_NOT_FOUND':
        return toolResult('Unknown workspaceId. Check the existing workspace ID before retrying.', true)
      case 'CORE_DEPENDENCY_CYCLE':
        return toolResult('Remove the cycle in dependsOn and retry.', true)
      case 'CORE_NO_DEFAULT_FOLDER':
        return toolResult('A default folder must be selected before proposing a new workspace.', true)
      default:
        return toolResult('Could not save the request. Check the arguments and retry.', true)
    }
  }
}

function rpcError(id: string | number | null, code: number, message: string): McpReply {
  return { status: 200, body: { jsonrpc: '2.0', id, error: { code, message } } }
}

export function createMcpHandler(appVersion: string, actions: Actions): CoreApi['handleMcp'] {
  return async (token, body) => {
    const run = actions.getRun(token)
    if (!run) return { status: 401, body: null }
    const parsed = request.safeParse(body)
    if (!parsed.success) return rpcError(null, -32600, 'Invalid Request')
    const { id, method, params } = parsed.data
    if (id === undefined) return { status: 202, body: null }
    const reply = (result: unknown) => ({ status: 200, body: { jsonrpc: '2.0', id, result } })
    switch (method) {
      case 'initialize': {
        const init = initialize.safeParse(params)
        if (!init.success) return rpcError(id, -32602, 'Expected protocolVersion')
        return reply({
          protocolVersion: init.data.protocolVersion, capabilities: { tools: {} },
          serverInfo: { name: 'cord', version: appVersion }
        })
      }
      case 'ping': return reply({})
      case 'tools/list': return reply({ tools: run.workspaceId === null ? assistantTools : itemTools })
      case 'tools/call': {
        const result = await callTool(actions, run, params, () => !!actions.getRun(token))
        return result ? reply(result) : { status: 401, body: null }
      }
      default: return rpcError(id, -32601, 'Method not found')
    }
  }
}
