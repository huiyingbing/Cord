import type { FileRef } from '../../../../contracts/conversation.js'

export function atWord(value: string, caret: number, refs: FileRef[] = []): { start: number; end: number; query: string } | null {
  const m = /(^|[^A-Za-z0-9._%+-])[@＠]([^\s@＠]*)$/.exec(value.slice(0, caret))
  if (!m) return null
  const start = caret - m[2]!.length - 1
  return refs.some((r) => start >= r.start && start < r.end) ? null : { start, end: caret, query: m[2]! }
}

const joined = (text: string, end: number) => /^\.?[A-Za-z0-9_]/.test(text.slice(end, end + 2))
const moved = (r: FileRef, by: number): FileRef => ({ ...r, start: r.start + by, end: r.end + by })

function changed(before: string, after: string, caret: number): { from: number; to: number; till: number } {
  const max = Math.min(before.length, after.length)
  let tail = after.length - caret
  if (tail > max || before.slice(before.length - tail) !== after.slice(caret)) {
    tail = 0
    while (tail < max && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  }
  let from = 0
  while (from < max - tail && before[from] === after[from]) from++
  return { from, to: before.length - tail, till: after.length - tail }
}

export function shiftRefs(refs: FileRef[], before: string, after: string, caret: number, composing = false): FileRef[] {
  if (refs.length === 0) return refs
  if (before === after) return refs.filter((r) => composing || !joined(after, r.end))
  const { from, to } = changed(before, after, caret)
  return refs
    .filter((r) => r.end <= from || r.start >= to)
    .map((r) => (r.start >= to ? moved(r, after.length - before.length) : r))
    .filter((r) => composing || !joined(after, r.end))
}

export function cutRefs(refs: FileRef[], start: number, end: number): FileRef[] {
  return refs.filter((r) => r.start >= start && r.end <= end).map((r) => moved(r, -start))
}

export function pasteRefs(refs: FileRef[], before: string, after: string, caret: number, clip: { text: string; refs: FileRef[] }): FileRef[] {
  const start = caret - clip.text.length
  if (start < 0 || after.slice(start, caret) !== clip.text) return shiftRefs(refs, before, after, caret)
  const kept = shiftRefs(refs, before, after, caret).filter((r) => r.end <= start || r.start >= caret)
  return [...kept, ...clip.refs.map((r) => moved(r, start)).filter((r) => !joined(after, r.end))].sort((a, b) => a.start - b.start)
}

type Marked = { text: string; refs: FileRef[] }

export interface Past {
  list: Marked[]
  at: number
}
const PAST_LIMIT = 1000

export function remember(past: Past, old: Marked, now: Marked): void {
  if (old.refs.length === 0 && now.refs.length === 0) return
  past.list.length = Math.min(past.list.length, past.at + 1)
  const last = past.list.at(-1)
  if (!last || (last.text !== old.text && old.text !== now.text)) past.list.push(old)
  past.list.push(now)
  if (past.list.length > PAST_LIMIT) past.list.splice(0, past.list.length - PAST_LIMIT)
  past.at = past.list.length - 1
}

export function recall(past: Past, before: string, after: string, step: -1 | 1): FileRef[] | null {
  for (let i = past.list[past.at]?.text === before ? past.at + step : past.at; past.list[i]; i += step)
    if (past.list[i]!.text === after) {
      past.at = i
      return past.list[i]!.refs
    }
  return null
}

export function trimRefs(text: string, refs: FileRef[]): { text: string; refs: FileRef[] } {
  const value = text.trim()
  const lead = text.length - text.trimStart().length
  return { text: value, refs: refs.map((r) => moved(r, -lead)).filter((r) => r.start >= 0 && r.end <= value.length) }
}

export function putBack(failed: { text: string; refs: FileRef[] }, now: { text: string; refs: FileRef[] }): { text: string; refs: FileRef[] } {
  if (!now.text) return failed
  return { text: failed.text + '\n' + now.text, refs: [...failed.refs, ...now.refs.map((r) => moved(r, failed.text.length + 1))] }
}

export function oldRefs(text: string, files: string[]): FileRef[] {
  const byName = new Map<string, string[]>()
  for (const path of files) {
    const name = path.slice(path.lastIndexOf('/') + 1)
    byName.set(name, [...(byName.get(name) ?? []), path])
  }
  const refs: FileRef[] = []
  for (const name of [...byName.keys()].sort((a, b) => b.length - a.length)) {
    const paths = byName.get(name)!
    for (let start = text.indexOf('@' + name); start >= 0; start = text.indexOf('@' + name, start + 1)) {
      const end = start + name.length + 1
      if (!joined(text, end) && !refs.some((r) => start < r.end && end > r.start)) refs.push({ start, end, path: paths.length === 1 ? paths[0]! : '' })
    }
  }
  return refs.filter((r) => r.path).sort((a, b) => a.start - b.start)
}

export type TextPart = { text: string; ref?: undefined } | { ref: FileRef; name: string }

export function splitRefs(text: string, refs: FileRef[]): TextPart[] {
  const parts: TextPart[] = []
  let at = 0
  for (const ref of refs) {
    if (ref.start > at) parts.push({ text: text.slice(at, ref.start) })
    parts.push({ ref, name: text.slice(ref.start + 1, ref.end) })
    at = ref.end
  }
  if (at < text.length) parts.push({ text: text.slice(at) })
  return parts
}
