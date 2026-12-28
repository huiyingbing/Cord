import { describe, expect, it } from 'vitest'
import type { EngineId } from '../../contracts/engine.js'
import { AppUsageEvent } from '../../contracts/usage.js'
import { createOnboardingUsage } from './onboarding-usage.js'

function setup(onboarding = true) {
  const s = { now: 0, onboarding, events: [] as AppUsageEvent[] }
  const usage = createOnboardingUsage({
    now: () => s.now,
    onboarding: () => s.onboarding,
    connectedBefore: () => s.events.flatMap((e) => (e.event === 'engine_connected' ? [e.engine] : [])),
    record: (e) => s.events.push(AppUsageEvent.parse(e))
  })
  return { s, usage }
}
const status = (engine: EngineId, installed: boolean, loggedIn: boolean) => ({ engine, installed, loggedIn, version: null, plan: null })

describe('the usage log during onboarding', () => {
  it('records missing, installed, signed in and connected once each, even after repeated checks', () => {
    const { s, usage } = setup()
    s.now = 1000
    usage.detected([status('codex', false, false), status('claude_code', true, true)], 500)
    s.now = 61_000
    usage.detected([status('codex', true, false), status('claude_code', true, true)], 60_900)
    usage.login('codex', false, 60_000)
    s.now = 90_000
    usage.login('codex', true, 80_000)
    usage.detected([status('codex', true, true), status('claude_code', true, true)], 89_000)
    usage.detected([status('codex', true, true), status('claude_code', true, true)], 89_000)
    usage.model('codex', true, 89_500)
    usage.model('codex', true, 89_500)
    expect(s.events).toEqual([
      { event: 'onboarding_step', engine: null, step: 'detect', ok: true, seconds: 0.5 },
      { event: 'onboarding_step', engine: 'codex', step: 'install', ok: false, seconds: 0 },
      { event: 'engine_connected', engine: 'claude_code', first: true, seconds: 1 },
      { event: 'onboarding_step', engine: 'codex', step: 'install', ok: true, seconds: 60 },
      { event: 'onboarding_step', engine: 'codex', step: 'login', ok: false, seconds: 1 },
      { event: 'onboarding_step', engine: 'codex', step: 'login', ok: true, seconds: 10 },
      { event: 'engine_connected', engine: 'codex', first: false, seconds: 90 },
      { event: 'onboarding_step', engine: 'codex', step: 'model', ok: true, seconds: 0.5 }
    ])
  })

  it('after onboarding, records only agents that connect later', () => {
    const { s, usage } = setup(false)
    usage.detected([status('codex', true, true), status('claude_code', true, false)], 0)
    expect(s.events).toEqual([])
    usage.login('claude_code', true, 0)
    s.now = 5000
    usage.detected([status('codex', true, true), status('claude_code', true, true)], 4000)
    expect(s.events).toEqual([{ event: 'engine_connected', engine: 'claude_code', first: true, seconds: 5 }])
  })
})
