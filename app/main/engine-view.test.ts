import { expect, it } from 'vitest'
import type { EngineAdapter, EngineCapabilities, EngineInput } from '../../contracts/engine.js'
import { knownModels, withShownEffort } from './engine-view.js'

const option = (id: string) => ({ id, label: id })
const caps = {
  models: [
    { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', efforts: ['medium', 'ultra'].map(option), defaultEffort: 'medium' },
    { id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: ['low', 'medium'].map(option), defaultEffort: 'medium' }
  ]
} as EngineCapabilities

it("the agent gets the same effort the interface shows, falling back to a new model's default", () => {
  const got: (string | null)[] = []
  const driver = { id: 'codex', capabilities: async () => caps, start: (input: EngineInput) => (got.push(input.effort), {}) } as unknown as EngineAdapter
  let read: EngineCapabilities | undefined = caps
  const adapter = withShownEffort(driver, () => read)
  const start = (model: string, effort: string | null) => adapter.start({ model, effort } as EngineInput)
  start('gpt-6.2-astra', 'ultra')
  start('gpt-6-luna', 'ultra')
  start('gpt-6-luna', null)
  start('unknown', 'ultra')
  read = undefined
  start('gpt-6-luna', 'ultra')
  expect(got).toEqual(['ultra', 'medium', null, 'ultra', 'ultra'])
  expect(adapter.id).toBe('codex')
})

it('uses remembered model names while an agent is unavailable, and only live ones once it is back', () => {
  const names = { 'gpt-6.2-astra': 'GPT-6.2-Astra' }
  expect(knownModels(false, undefined, names)).toEqual([{ id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' }])
  expect(knownModels(false, undefined, undefined)).toEqual([])
  expect(knownModels(true, undefined, names)).toEqual([])
  expect(knownModels(true, caps, names)).toBe(caps.models)
})
