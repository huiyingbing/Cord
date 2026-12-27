import type { EngineId } from '../../contracts/engine.js'

export const authorNames = {
  assistant: 'Assistant', codex: 'Codex', claude_code: 'Claude Code'
} as const satisfies Record<'assistant' | EngineId, string>

export function recordDate(at: number) {
  const local = new Date(at)
  return `${local.getMonth() + 1}/${local.getDate()}`
}
