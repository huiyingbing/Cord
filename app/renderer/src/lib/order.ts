import type { Activity, MovePlace, Progress, WorkItem } from '../../../../contracts/workspace.js'

export function moved(list: readonly string[], id: string, target: string, place: MovePlace): string[] | null {
  if (id === target || !list.includes(id) || !list.includes(target)) return null
  const rest = list.filter((x) => x !== id)
  rest.splice(rest.indexOf(target) + (place === 'after' ? 1 : 0), 0, id)
  return rest.every((x, i) => x === list[i]) ? null : rest
}

export function reorder<X>(list: X[], idOf: (x: X) => string, id: string, target: string, place: MovePlace): X[] {
  const order = moved(list.map(idOf), id, target, place)
  return order ? order.map((x) => list.find((y) => idOf(y) === x)!) : list
}

export function feedRows(items: WorkItem[], progress: Progress[]) {
  return items.map((item) => {
    const own = progress.filter((p) => p.workItemId === item.id)
    return { item, latest: own.reduce<Progress | null>((a, p) => (!a || p.createdAt >= a.createdAt ? p : a), null) }
  })
}

export interface RecordView {
  id: string
  actor: Activity['actor']
  text: string
  workItemId: string | null
  createdAt: number
  wrote: boolean
}

export function recordRows(activity: Activity[], progress: Progress[]): RecordView[] {
  const rows: RecordView[] = [
    ...activity.map((a) => ({ id: a.id, actor: a.actor, text: a.text, workItemId: a.workItemId, createdAt: a.createdAt, wrote: false })),
    ...progress.map((p) => ({ id: p.id, actor: p.author, text: p.text, workItemId: p.workItemId, createdAt: p.createdAt, wrote: p.author === 'user' }))
  ]
  return rows.map((r, i) => ({ r, i })).sort((a, b) => b.r.createdAt - a.r.createdAt || a.i - b.i).map((x) => x.r)
}
