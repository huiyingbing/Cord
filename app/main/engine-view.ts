import type { EngineAdapter, EngineCapabilities } from '../../contracts/engine.js'
import { actualEffort } from '../renderer/src/lib/effort.js'

export function withShownEffort(driver: EngineAdapter, caps: () => EngineCapabilities | undefined): EngineAdapter {
  return {
    ...driver,
    start: (input) => {
      const c = caps()
      const known = c?.models.some((m) => m.id === input.model)
      return driver.start({ ...input, effort: input.effort && known ? actualEffort(c, input.model, input.effort) : input.effort })
    }
  }
}

export function knownModels(available: boolean, caps: EngineCapabilities | undefined, names: Record<string, string> | undefined): { id: string; label: string }[] {
  if (caps) return caps.models
  return available ? [] : Object.entries(names ?? {}).map(([id, label]) => ({ id, label }))
}
