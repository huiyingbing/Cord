import { readFileSync, statSync } from 'node:fs'
import { structuredPatch } from 'diff'
import { MAX_CHANGE_LINES, type FileChange } from '../../contracts/engine.js'

export const GAP = '…'

const MAX_LINE = 2000
const MAX_CHARS = 400_000

type Place = Pick<FileChange, 'path' | 'kind'> & { from?: string | null }

export interface Files {
  cwd: string
  read(path: string): string | null | undefined
}

export const unknownChange = (path: string): FileChange => fileChange({ path, kind: 'edit' }, [GAP])

export function fileChange({ path, kind, from = null }: Place, all: string[]): FileChange {
  const lines: string[] = []
  let chars = 0
  for (const line of all) {
    if (lines.length >= MAX_CHANGE_LINES || chars > MAX_CHARS) break
    lines.push(line.length > MAX_LINE ? line.slice(0, MAX_LINE) + GAP : line)
    chars += line.length
  }
  const count = (sign: string) => all.reduce((n, l) => n + (l[0] === sign ? 1 : 0), 0)
  return { path, from, kind, lines, omitted: all.length - lines.length, added: count('+'), removed: count('-') }
}

export function wholeFile(path: string, kind: 'add' | 'delete', content: string): FileChange {
  return fileChange({ path, kind }, splitLines(content).map((l) => (kind === 'add' ? '+' : '-') + l))
}

export function compare(path: string, before: string, after: string): FileChange | null {
  const [a, b] = [before, after].map((x) => x.replaceAll('\r\n', '\n')) as [string, string]
  if (a === b) return null
  const patch = structuredPatch('', '', a, b, '', '', { context: 3, timeout: 200 })
  const hunks = patch ? patch.hunks.map((h) => h.lines) : [[...splitLines(a).map((l) => '-' + l), ...splitLines(b).map((l) => '+' + l)]]
  return fileChange({ path, kind: 'edit' }, joinHunks(hunks))
}

export function joinHunks(hunks: string[][]): string[] {
  return hunks
    .map((h) => h.filter((l) => l[0] !== '\\').map((l) => l.replace(/\r$/, '') || ' '))
    .filter((h) => h.length > 0)
    .flatMap((h, i) => (i ? [GAP, ...h] : h))
}

export function unifiedHunks(diff: string): string[][] {
  const hunks: string[][] = []
  for (const line of splitLines(diff)) {
    if (line.startsWith('@@')) hunks.push([])
    else hunks.at(-1)?.push(line)
  }
  return hunks
}

export function readText(path: string): string | null | undefined {
  try {
    if (statSync(path).size > 2_000_000) return undefined
    const text = readFileSync(path, 'utf8')
    return text.includes('\0') ? undefined : text
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined
  }
}

function splitLines(text: string): string[] {
  if (!text) return []
  const lines = text.replaceAll('\r\n', '\n').split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}
