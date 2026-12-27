import type Database from 'better-sqlite3'
import { MAX_CHANGE_LINES, type ChangeLines, type FileChange } from '../../contracts/engine.js'

type FileRow = Pick<FileChange, 'from' | 'kind' | 'added' | 'removed' | 'omitted'> & { seq: number; used: number }
type Part = { seq: number; lines: string }

function takeLines(file: Pick<FileRow, 'used' | 'omitted'>, lines: string[]) {
  const separator = file.used ? 1 : 0
  const kept = lines.slice(0, Math.max(0, MAX_CHANGE_LINES - file.used - separator))
  file.omitted += lines.length - kept.length
  if (kept.length) file.used += separator + kept.length
  return kept
}

export function createFileChangeWriter(db: Database.Database) {
  const find = db.prepare<[string, string], FileRow>(`
    SELECT seq, fromPath AS "from", kind, added, removed, used, omitted
    FROM file_change WHERE runId = ? AND path = ?
  `)
  const insert = db.prepare(`
    INSERT INTO file_change (runId, path, fromPath, kind, added, removed, used, omitted)
    VALUES (@runId, @path, @from, @kind, @added, @removed, @used, @omitted)
  `)
  const update = db.prepare(`
    UPDATE file_change SET path = @path, fromPath = @from, kind = @kind, added = @added,
      removed = @removed, used = @used, omitted = @omitted WHERE seq = @seq
  `)
  const remove = db.prepare('DELETE FROM file_change WHERE seq = ?')
  const append = db.prepare('INSERT INTO file_change_part (fileId, lines) VALUES (?, ?)')
  const moveParts = db.prepare('UPDATE file_change_part SET fileId = ? WHERE fileId = ?')
  const parts = db.prepare<[number], Part>('SELECT seq, lines FROM file_change_part WHERE fileId = ? ORDER BY seq')
  const removePart = db.prepare('DELETE FROM file_change_part WHERE seq = ?')
  const shortenPart = db.prepare('UPDATE file_change_part SET lines = ? WHERE seq = ?')

  function combine(source: FileRow, target: FileRow) {
    const first = source.seq < target.seq ? source : target
    const later = first === source ? target : source
    moveParts.run(first.seq, later.seq)
    remove.run(later.seq)
    first.added += later.added
    first.removed += later.removed
    first.omitted += later.omitted
    const used = first.used + later.used + (first.used && later.used ? 1 : 0)
    if (used <= MAX_CHANGE_LINES) {
      first.used = used
      return first
    }
    first.used = 0
    for (const part of parts.all(first.seq)) {
      const lines: string[] = JSON.parse(part.lines)
      const kept = takeLines(first, lines)
      if (!kept.length) removePart.run(part.seq)
      else if (kept.length < lines.length) shortenPart.run(JSON.stringify(kept), part.seq)
    }
    return first
  }

  function save(runId: string, change: FileChange) {
    const { path, from, kind } = change
    const moved = from !== null && from !== path
    const source = moved ? find.get(runId, from) : undefined
    const target = find.get(runId, path)

    let origin: string | null
    if (moved && source?.kind !== 'add') origin = source?.from ?? from
    else if (target) origin = target.kind === 'add' ? null : target.from ?? path
    else origin = moved || kind === 'add' ? null : path

    const previous = source && target ? combine(source, target) : source ?? target
    if (previous && origin === null && kind === 'delete') {
      remove.run(previous.seq)
      return
    }
    const file = {
      path, from: origin === path ? null : origin,
      kind: origin === null ? 'add' : kind === 'delete' ? 'delete' : 'edit',
      added: (previous?.added ?? 0) + change.added,
      removed: (previous?.removed ?? 0) + change.removed,
      omitted: (previous?.omitted ?? 0) + change.omitted,
      used: previous?.used ?? 0
    }
    const kept = takeLines(file, change.lines)
    let fileId = previous?.seq
    if (fileId === undefined) fileId = Number(insert.run({ ...file, runId }).lastInsertRowid)
    else update.run({ ...file, seq: fileId })
    if (kept.length) append.run(fileId, JSON.stringify(kept))
  }

  return db.transaction((runId: string, changes: FileChange[]) => {
    for (const change of changes) save(runId, change)
  }).immediate
}

export function readFileChange(db: Database.Database, runId: string, path: string): ChangeLines | null {
  const rows = db.prepare<[string, string], { omitted: number; lines: string | null }>(`
    SELECT f.omitted, p.lines FROM file_change f LEFT JOIN file_change_part p ON p.fileId = f.seq
    WHERE f.runId = ? AND f.path = ? ORDER BY p.seq
  `).all(runId, path)
  if (!rows.length) return null
  const lines: string[] = []
  for (const row of rows) {
    if (row.lines === null) continue
    if (lines.length) lines.push('…')
    lines.push(...JSON.parse(row.lines))
  }
  return { lines, omitted: rows[0]!.omitted }
}
