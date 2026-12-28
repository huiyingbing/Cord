import { describe, expect, it } from 'vitest'
import type { EngineCapabilities } from '../../../../contracts/engine.js'
import { actualEffort, effortsOf, keepEffort } from './effort.js'

const levels = (...ids: string[]) => ids.map((id) => ({ id, label: id }))
const caps = {
  models: [
    { id: 'new', label: 'New', efforts: levels('low', 'medium', 'high', 'max'), defaultEffort: 'medium' },
    { id: 'old', label: 'Old', efforts: levels('low', 'high'), defaultEffort: 'high' },
    { id: 'plain', label: 'Plain', efforts: [], defaultEffort: null }
  ],
  efforts: levels('low', 'medium', 'high', 'max')
} as unknown as EngineCapabilities

describe('shows the effort level actually in use, never just "default"', () => {
  it("uses the model's default until one is chosen, and follows a model change", () => {
    expect(actualEffort(caps, 'new', null)).toBe('medium')
    expect(actualEffort(caps, 'old', null)).toBe('high')
  })
  it("uses the chosen level, or the model's default if the model doesn't have it", () => {
    expect(actualEffort(caps, 'new', 'max')).toBe('max')
    expect(actualEffort(caps, 'old', 'max')).toBe('high')
  })
  it('shows nothing for models without effort levels', () => {
    expect(effortsOf(caps, 'plain')).toEqual([])
    expect(actualEffort(caps, 'plain', 'high')).toBeNull()
  })
  it("shows nothing until the agent's details have loaded, unless a level was chosen", () => {
    expect(actualEffort(undefined, 'new', null)).toBeNull()
    expect(actualEffort(undefined, 'new', 'high')).toBe('high')
  })
  it("drops a level the new model doesn't have", () => {
    expect(keepEffort(caps, 'old', 'high')).toBe('high')
    expect(keepEffort(caps, 'old', 'max')).toBeNull()
  })
})
