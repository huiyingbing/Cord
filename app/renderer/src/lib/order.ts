import type { MovePlace, Progress, WorkItem } from '../../../../contracts/workspace.js'

export function moved(list: readonly string[], id: string, target: string, place: MovePlace): string[] | null {
  if (id === target || !list.includes(id) || !list.includes(target)) return null
  const rest = list.filter((x) => x !== id)
  rest.splice(rest.indexOf(target) + (place === 'after' ? 1 : 0), 0, id)
  return rest.every((x, i) => x === list[i]) ? null : rest
}

export function feedRows(items: WorkItem[], progress: Progress[]) {
  return items.map((item) => {
    const own = progress.filter((p) => p.workItemId === item.id)
    return { item, latest: own.reduce<Progress | null>((a, p) => (!a || p.createdAt >= a.createdAt ? p : a), null) }
  })
}
