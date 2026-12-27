import { useEffect } from 'react'
import type { EngineId } from '../../../../contracts/engine.js'
import { ENGINES, useStore } from './store.js'

export function useCaps(engine: EngineId | undefined) {
  const caps = useStore((s) => (engine ? s.caps[engine] : null))
  const missing = caps === undefined
  useEffect(() => {
    if (engine && missing) void useStore.getState().loadCaps(engine)
  }, [engine, missing])
  return caps
}

export function useAllCaps() {
  for (const engine of ENGINES) useCaps(engine)
  return useStore((s) => s.caps)
}

export function useCapsAgain(engine: EngineId) {
  useEffect(() => {
    const s = useStore.getState()
    if (s.caps[engine] === null && s.engines?.some((e) => e.engine === engine && e.loggedIn)) void s.loadCaps(engine)
  }, [engine])
}
