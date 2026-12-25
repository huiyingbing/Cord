import type { EngineInput } from '../../contracts/engine.js'

export function isBackgroundRun(input: Pick<EngineInput, 'folders' | 'mcp'>): boolean {
  return input.mcp === null && input.folders.length === 0
}
