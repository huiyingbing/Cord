import type { WorkItem, Workspace } from '../../contracts/workspace.js'

export function nextItemId(workspace: Workspace, items: WorkItem[]): string | null {
  if (workspace.status === 'delivered') return null
  const done = new Set(items.filter(item => item.status === 'done').map(item => item.id))
  let first: string | null = null
  let next: WorkItem | undefined
  for (const item of items) {
    if (done.has(item.id)) continue
    first ??= item.id
    if (!item.dependsOn.every(id => done.has(id))) continue
    if (!next || (item.due && (!next.due || item.due < next.due))) next = item
  }
  return next?.id ?? first
}
