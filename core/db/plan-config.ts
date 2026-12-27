import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { Translate } from '../../contracts/i18n.js'
import { PlanConfig, type PlanItem, type WorkspaceView } from '../../contracts/workspace.js'

export function dependenciesChanged(before: readonly string[], after: readonly string[]) {
  return before.length !== after.length || before.some((id, index) => id !== after[index])
}

export function toConfig({ workspace, items }: WorkspaceView): PlanConfig {
  const { name, folder, goal, deliverTo, format } = workspace
  return {
    name, folder, goal, deliverTo, format,
    items: items.map(({ id, title, description, engine, model, start, due, priority, dependsOn }) =>
      ({ key: id, title, description, engine, model, start, due, priority, dependsOn }))
  }
}

export function mergeSettings(current: PlanConfig, input: PlanConfig, base = current): PlanConfig {
  const original = new Map(base.items.map(row => [row.key, row]))
  const latest = new Map(current.items.map(row => [row.key, row]))
  const items: PlanItem[] = []
  for (const row of input.items) {
    const old = original.get(row.key)
    if (!old) {
      items.push(row)
      continue
    }
    const now = latest.get(row.key)
    if (!now) continue
    const modelChanged = row.engine !== old.engine || row.model !== old.model
    items.push({
      ...now,
      title: row.title === old.title ? now.title : row.title,
      engine: modelChanged ? row.engine : now.engine,
      model: modelChanged ? row.model : now.model,
      start: row.start === old.start ? now.start : row.start,
      due: row.due === old.due ? now.due : row.due
    })
  }
  for (const row of current.items) {
    if (!original.has(row.key)) items.push(row)
  }
  return {
    ...current, items,
    name: input.name === base.name ? current.name : input.name,
    folder: input.folder === base.folder ? current.folder : input.folder
  }
}

const date = z.iso.date().nullable()

export function validateConfig(input: PlanConfig, draft = false): PlanConfig {
  const config = PlanConfig.parse(input)
  if (!isAbsolute(config.folder)) throw new Error('CORE_FOLDER_NOT_ABSOLUTE')
  if (!draft && (!config.name.trim() || !config.items.length || config.items.some(item => !item.title.trim()))) {
    throw new Error('CORE_PLAN_INCOMPLETE')
  }
  const keys = new Set(config.items.map(item => item.key))
  if (keys.size !== config.items.length) throw new Error('CORE_DUPLICATE_ITEM_KEY')

  const dependents = new Map<string, PlanItem[]>()
  const remaining = new Map<string, number>()
  const ready: PlanItem[] = []
  for (const item of config.items) {
    date.parse(item.start)
    date.parse(item.due)
    if (!draft && item.start !== null && item.due !== null && item.start > item.due) {
      throw new Error('CORE_START_AFTER_DUE')
    }
    item.dependsOn = [...new Set(item.dependsOn.filter(key => keys.has(key)))]
    if (!item.dependsOn.length) ready.push(item)
    remaining.set(item.key, item.dependsOn.length)
    for (const key of item.dependsOn) {
      if (!dependents.has(key)) dependents.set(key, [])
      dependents.get(key)!.push(item)
    }
  }
  for (const item of ready) {
    for (const next of dependents.get(item.key) ?? []) {
      const count = remaining.get(next.key)! - 1
      remaining.set(next.key, count)
      if (!count) ready.push(next)
    }
  }
  if (ready.length !== config.items.length) throw new Error('CORE_DEPENDENCY_CYCLE')
  return config
}

export function describeChanges(before: WorkspaceView, config: PlanConfig, t: Translate): string[] {
  const changes: string[] = []
  if (before.workspace.name !== config.name) changes.push(t('activity.change.name', { name: config.name }))
  if (before.workspace.folder !== config.folder) changes.push(t('activity.change.folder'))
  const previous = new Map(before.items.map(item => [item.id, item]))
  const kept = new Set<string>()
  let lastPosition = -1
  let reordered = false
  for (const { key, title, engine, model, start, due } of config.items) {
    const item = previous.get(key)
    if (!item) {
      changes.push(t('activity.change.added', { title }))
      continue
    }
    kept.add(key)
    if (item.title !== title || item.engine !== engine || item.model !== model || item.start !== start || item.due !== due) {
      changes.push(t('activity.change.edited', { title }))
    }
    if (item.position < lastPosition) reordered = true
    lastPosition = item.position
  }
  for (const { id, title } of before.items) {
    if (!kept.has(id)) changes.push(t('activity.change.removed', { title }))
  }
  if (reordered) changes.push(t('activity.change.reordered'))
  return changes
}
