import type Database from 'better-sqlite3'
import { MAX_FOUND_ITEMS, MAX_LOOKUP_CHARS } from '../../contracts/lookup.js'
import type { WorkItemStatus } from '../../contracts/status.js'
import type { PlanConfig } from '../../contracts/workspace.js'
import { record } from '../assistant/instructions.js'
import { latestPlan } from './plan-replacement.js'
import { lookupVersion, type LookupTarget } from './session-context.js'
import { getWorkspace } from './workspace-data.js'
import { getWorkspaceRecord } from './workspace-record.js'

function partText(header: string, notes: string, label: string, part: number) {
  if (notes) header += `\n${label}\n`
  if (header.length + notes.length <= MAX_LOOKUP_CHARS) {
    if (part !== 1) throw new Error('CORE_INVALID_PART')
    return header + notes
  }
  const upper = header.length + notes.length
  const size = MAX_LOOKUP_CHARS - `Part ${upper} of ${upper}\n`.length
  let count = 0
  let requested = ''
  let offset = 0
  while (header.length - offset > size) {
    let end = offset + header.slice(offset, offset + size).lastIndexOf('\n') + 1
    if (end <= offset) {
      end = offset + size
      if (/[\udc00-\udfff]/.test(header[end]!)) end--
    }
    if (++count === part) requested = header.slice(offset, end)
    offset = end
  }
  let prefix = header.slice(offset)
  let end = notes.length
  do {
    let start = Math.max(0, end - (size - prefix.length))
    if (start && notes[start - 1] !== '\n') {
      const nextLine = notes.slice(start, end - 1).indexOf('\n')
      if (nextLine >= 0) start += nextLine + 1
      else if (prefix && (end <= size || notes.slice(end - size, start).includes('\n'))) start = end
      else if (/[\udc00-\udfff]/.test(notes[start]!)) start++
    }
    if (++count === part) requested = prefix + notes.slice(start, end)
    prefix = ''
    end = start
  } while (end)
  if (part > count) throw new Error('CORE_INVALID_PART')
  return `Part ${part} of ${count}\n${requested}`
}

export function cardDetails(planId: string, { name, goal, deliverTo, format, items }: PlanConfig) {
  const positions = new Map(items.map(({ key }, index) => [key, index + 1]))
  return [
    record({ planId, name, goal, deliverTo, format }),
    ...items.map(({ title, description, engine, model, due, priority, dependsOn }) => record({
      title, description, engine, model, due: due ?? undefined, priority,
      dependsOn: dependsOn.flatMap(key => positions.get(key) ?? [])
    }))
  ].join('\n')
}

function readProject(db: Database.Database, workspaceId: string, part: number) {
  const { workspace, items } = getWorkspace(db, workspaceId)
  const { id, name, folder, goal, deliverTo, format, deadline, status, hidden } = workspace
  const titles = new Map(items.map(item => [item.id, item.title]))
  const details = db.prepare<[string], { entered: number; progress: string | null; files: string }>(`
    SELECT introducedAt IS NOT NULL AS entered,
      (SELECT text FROM progress WHERE workItemId = i.id ORDER BY seq DESC LIMIT 1) AS progress,
      (SELECT json_group_array(path ORDER BY seq) FROM artifact WHERE workItemId = i.id) AS files
    FROM work_item i WHERE id = ?
  `)
  const lines = [record({ id, name, folder, goal, deliverTo, format, deadline: deadline ?? undefined, status, hidden })]
  for (const { id, title, description, status, engine, model, start, due, dependsOn } of items) {
    const { entered, progress, files } = details.get(id)!
    lines.push(record({
      id, entered: !!entered, title, description, status, engine, model, start: start ?? undefined, due: due ?? undefined,
      dependsOnTitles: dependsOn.map(key => titles.get(key)), progress: progress ?? undefined, files: JSON.parse(files)
    }))
  }
  const notes = getWorkspaceRecord(db, workspaceId).text
  return partText(lines.join('\n'), notes, 'Workspace record', part)
}

export function createWorkspaceLookup(db: Database.Database) {
  const readWorkspace = db.transaction((target: LookupTarget, part: number) => {
    if ('planId' in target) {
      const plan = latestPlan(db, target.planId)
      if (plan.workspaceId === null) {
        if (plan.status !== 'open') throw new Error('CORE_PLAN_NOT_FOUND')
        const draft = db.prepare('SELECT draft FROM plan WHERE id = ?').pluck().get(plan.id) as string
        return {
          text: partText(cardDetails(plan.id, JSON.parse(draft)), plan.record, 'Card background', part),
          seen: lookupVersion(db, { planId: plan.id })
        }
      }
      target = { workspaceId: plan.workspaceId }
    }
    return { text: readProject(db, target.workspaceId, part), seen: lookupVersion(db, target) }
  })

  type Filter = { status?: WorkItemStatus; dueFrom?: string; dueTo?: string }
  type Item = { id: string; title: string; status: string; due: string | null; workspace: string; workspaceId: string }
  const find = db.prepare<Record<string, string | null>, Item & { hidden: number; delivered: number; total: number }>(`
    SELECT i.id, i.title, i.status, i.due, w.name AS workspace, i.workspaceId,
           w.hidden, w.status = 'delivered' AS delivered, count(*) OVER () AS total
    FROM work_item i JOIN workspace w ON w.id = i.workspaceId
    WHERE (@status IS NULL OR i.status = @status)
      AND (@dueFrom IS NULL OR i.due >= @dueFrom)
      AND (@dueTo IS NULL OR i.due <= @dueTo)
    ORDER BY i.due IS NULL, i.due, w.pinned DESC, w.position DESC, w.seq DESC, i.position
    LIMIT ${MAX_FOUND_ITEMS}
  `)
  function findItems({ status, dueFrom, dueTo }: Filter) {
    const found = find.all({ status: status ?? null, dueFrom: dueFrom ?? null, dueTo: dueTo ?? null })
    return [
      `Work items: ${found[0]?.total ?? 0} total, ${found.length} shown.`,
      ...found.map(({ total, due, hidden, delivered, ...item }) => record({
        ...item, due: due ?? undefined, hidden: hidden ? true : undefined, delivered: delivered ? true : undefined
      }))
    ].join('\n')
  }
  return { readWorkspace, findItems }
}
