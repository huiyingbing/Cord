import type { EngineInput } from '../../contracts/engine.js'

export function composePrompt(input: EngineInput): string {
  const parts: string[] = []
  const add = (title: string, body: string) => {
    if (body.trim()) parts.push(`<${title}>\n${body.trim()}\n</${title}>`)
  }
  if (input.rulesUpdated && input.cordRules.trim()) add('cord_rules', `These rules replace any earlier Cord rules in this conversation.\n${input.cordRules}`)
  add('cord_instructions', input.cordInstructions)
  add('custom_instructions', input.customInstructions)
  add('user_memory', input.memory)
  add('workspace_record', input.workspaceRecord)
  add('handoff', input.handoff ?? '')
  if (parts.length === 0) return input.prompt
  return `${parts.join('\n\n')}\n\n<user_message>\n${input.prompt}\n</user_message>`
}
