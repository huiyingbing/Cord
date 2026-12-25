import type { EngineCapabilities, EngineOption } from '../../../../contracts/engine.js'

export function effortsOf(caps: EngineCapabilities | null | undefined, model: string): EngineOption[] {
  return caps?.models.find((m) => m.id === model)?.efforts ?? caps?.efforts ?? []
}

export function actualEffort(caps: EngineCapabilities | null | undefined, model: string, chosen: string | null): string | null {
  if (!caps) return chosen
  const ids = effortsOf(caps, model).map((e) => e.id)
  if (chosen && ids.includes(chosen)) return chosen
  const fallback = caps.models.find((m) => m.id === model)?.defaultEffort
  return fallback && ids.includes(fallback) ? fallback : null
}

export function keepEffort(caps: EngineCapabilities | null | undefined, model: string, chosen: string | null): string | null {
  return chosen && effortsOf(caps, model).some((e) => e.id === chosen) ? chosen : null
}
