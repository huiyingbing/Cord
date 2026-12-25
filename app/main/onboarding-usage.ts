import type { EngineId } from '../../contracts/engine.js'
import type { AppUsageEvent } from '../../contracts/usage.js'
import type { EngineStatus } from '../../engines/types.js'

export interface OnboardingUsageOptions {
  now(): number
  onboarding(): boolean
  connectedBefore(): EngineId[]
  record(event: AppUsageEvent): void
}

export function createOnboardingUsage(o: OnboardingUsageOptions) {
  const openedAt = o.now()
  const waitingInstall = new Map<EngineId, number>()
  const waitingLogin = new Set<EngineId>()
  const connected = new Set<EngineId>()
  const modelsRead = new Set<EngineId>()
  let detected = false
  const since = (at: number) => Math.max(0, Math.round((o.now() - at) / 100) / 10)

  function step(engine: EngineId | null, name: 'detect' | 'install' | 'login' | 'model', ok: boolean, startedAt: number) {
    if (o.onboarding()) o.record({ event: 'onboarding_step', engine, step: name, ok, seconds: since(startedAt) })
  }

  return {
    detected(list: EngineStatus[], startedAt: number) {
      if (!detected) step(null, 'detect', true, startedAt)
      detected = true
      for (const s of list) {
        if (!s.installed) {
          if (!waitingInstall.has(s.engine)) {
            waitingInstall.set(s.engine, o.now())
            step(s.engine, 'install', false, o.now())
          }
          continue
        }
        const missingSince = waitingInstall.get(s.engine)
        if (missingSince !== undefined) {
          step(s.engine, 'install', true, missingSince)
          waitingInstall.delete(s.engine)
        }
        if (!s.loggedIn) {
          waitingLogin.add(s.engine)
          continue
        }
        if (connected.has(s.engine) || !(o.onboarding() || waitingLogin.has(s.engine))) continue
        connected.add(s.engine)
        const before = o.connectedBefore()
        if (!before.includes(s.engine)) o.record({ event: 'engine_connected', engine: s.engine, first: before.length === 0, seconds: since(openedAt) })
      }
    },
    detectFailed: (startedAt: number) => step(null, 'detect', false, startedAt),
    login: (engine: EngineId, ok: boolean, startedAt: number) => step(engine, 'login', ok, startedAt),
    model(engine: EngineId, ok: boolean, startedAt: number) {
      if (modelsRead.has(engine)) return
      if (ok) modelsRead.add(engine)
      step(engine, 'model', ok, startedAt)
    }
  }
}
