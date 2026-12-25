import { INITIAL_WORK_DEFAULTS, resolveWorkDefault, type WorkDefault } from '../../../../contracts/conversation.js'
import type { EngineCapabilities, EngineId } from '../../../../contracts/engine.js'
import { useStore } from './store.js'

export function workDefault(engine: EngineId, caps: EngineCapabilities | null | undefined): WorkDefault {
  const saved = (useStore.getState().settings?.workDefaults ?? INITIAL_WORK_DEFAULTS)[engine]
  return resolveWorkDefault(saved, caps?.models ?? [], caps?.defaultModel ?? null)
}

export function workEffort(engine: EngineId, model: string, caps: EngineCapabilities | null | undefined): string | null {
  const d = workDefault(engine, caps)
  return d.model === model ? d.effort : null
}
