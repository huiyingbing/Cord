import { useMemo } from 'react'
import type { RunningCommand } from '../../../../contracts/engine.js'
import type { TextKey } from '../i18n/index.js'
import { useStore, type T } from './store.js'

export function useCommands(conversationId: string | undefined): RunningCommand[] {
  const all = useStore((s) => s.commands)
  return useMemo(() => all.filter((c) => c.conversationId === conversationId), [all, conversationId])
}

export function commandsLine(t: T, list: RunningCommand[]): string {
  const key = list.every((c) => c.engine === 'claude_code') ? 'cmd.background' : 'cmd.running'
  return t((list.length === 1 ? `${key}One` : key) as TextKey, { n: list.length })
}

export function lasted(t: T, ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s >= 3600) return t('time.hm', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) })
  return s >= 60 ? t('time.ms', { m: Math.floor(s / 60), s: s % 60 }) : t('time.s', { s })
}

const HEIGHT = 420
const GAP = 6

export function cardSide(box: { top: number; bottom: number }, row: { top: number; bottom: number }): { side: 'up' | 'down'; height: number } {
  const above = row.top - box.top - GAP
  const below = box.bottom - row.bottom - GAP
  const side = above >= HEIGHT || above >= below ? 'up' : 'down'
  return { side, height: Math.max(0, Math.min(HEIGHT, side === 'up' ? above : below)) }
}
