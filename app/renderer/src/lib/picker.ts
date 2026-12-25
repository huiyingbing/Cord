import type { EngineCapabilities, EngineId } from '../../../../contracts/engine.js'
import type { EngineState } from '../../../shared/ipc.js'
import type { T } from './store.js'

type Caps = EngineCapabilities | null | undefined

export function pickerNote(t: T, state: EngineState | undefined, caps: Caps): string | null {
  if (state && !state.installed) return t('picker.notInstalled')
  if (state && !state.loggedIn) return t('picker.notReady')
  if (caps?.models.length) return null
  return t(!state || caps === undefined ? 'quota.loading' : 'quota.unavailable')
}

export function firstReady(engines: EngineState[] | null, caps: Partial<Record<EngineId, Caps>>): EngineId {
  const ready = (engine: EngineId) => {
    const state = engines?.find((e) => e.engine === engine)
    return !!caps[engine]?.models.length && (!state || (state.installed && state.loggedIn))
  }
  return (['claude_code', 'codex'] as const).find(ready) ?? 'claude_code'
}

const WIDTH = 348
const REST = 60
const GAP = 4
const EDGE = 8
const TWO = 128

export interface CardSpot {
  left: number
  top?: number
  bottom?: number
  list: number
}

export function cardSpot(field: { top: number; bottom: number; left: number }, view: { width: number; height: number }): CardSpot {
  const left = Math.round(Math.max(EDGE, Math.min(field.left, view.width - WIDTH - EDGE)))
  const down = view.height - field.bottom - GAP - EDGE - REST
  const up = field.top - GAP - EDGE - REST
  return down >= TWO || down >= up
    ? { left, top: Math.round(field.bottom + GAP), list: Math.floor(Math.min(320, down)) }
    : { left, bottom: Math.round(view.height - field.top + GAP), list: Math.floor(Math.min(320, up)) }
}
