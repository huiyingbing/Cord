import type { EngineId } from '../../../../contracts/engine.js'
import type { WorkItemStatus } from '../../../../contracts/status.js'
import type { Activity } from '../../../../contracts/workspace.js'
import { engineName, type T } from './store.js'

export const STATUSES: WorkItemStatus[] = ['todo', 'in_progress', 'done']

export const STATUS_TONE: Record<WorkItemStatus, { bg: string; fg: string }> = {
  todo: { bg: 'var(--todo)', fg: 'var(--gray)' },
  in_progress: { bg: 'var(--progress-bg)', fg: 'var(--progress)' },
  done: { bg: 'var(--ok-bg)', fg: 'var(--ok)' }
}

export const engineInitials = (t: T, engine: EngineId): string => t(engine === 'codex' ? 'engine.codex.ini' : 'engine.claude_code.ini')

export function actorName(t: T, actor: Activity['actor']): string {
  if (actor === 'user') return t('left.you')
  if (actor === 'assistant') return t('left.assistant')
  return engineName(t, actor)
}

export function sizeLabel(t: T, size: number | null): string {
  if (size === null) return t('outputs.missing')
  if (size < 1024 * 1024) return t('outputs.kb', { n: Math.max(1, Math.round(size / 1024)) })
  return t('outputs.mb', { n: (size / 1024 / 1024).toFixed(1) })
}
