import { workspaceNameKey, type WorkspaceView } from '../../../../contracts/workspace.js'
import type { T } from './store.js'

export function nameTaken(t: T, workspaces: WorkspaceView[], name: string, own: string | null): string | null {
  const wanted = name.trim()
  if (!wanted) return null
  const key = workspaceNameKey(wanted)
  const same = workspaces.map((w) => w.workspace).filter((w) => w.id !== own && workspaceNameKey(w.name) === key)
  const found = same.find((w) => w.name === wanted) ?? same[0]
  if (!found) return null
  return t('cfg.nameTaken', {
    name: found.name,
    hidden: found.hidden ? t('cfg.nameTaken.hidden') : '',
    variant: found.name === wanted ? '' : t('cfg.nameTaken.variant')
  })
}
