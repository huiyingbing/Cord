import type { Dirent } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

export async function listFiles(root: string, limit: number, outputs: readonly string[] = []): Promise<string[]> {
  const read = new Map<string, Dirent[]>()
  const entries = async (dir: string) => {
    let list = read.get(dir)
    if (!list) {
      list = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
        if (dir === root) throw error
        return []
      })
      list = list.filter((e) => !e.name.startsWith('.') && e.name !== 'node_modules').sort((a, b) => a.name.localeCompare(b.name))
      read.set(dir, list)
    }
    return list
  }
  const listed = async (path: string) => {
    const names = relative(root, path).split(sep)
    const file = names.pop()
    let dir = root
    for (const name of names) {
      if (!(await entries(dir)).some((e) => e.name === name && e.isDirectory())) return false
      dir = join(dir, name)
    }
    return (await entries(dir)).some((e) => e.name === file && e.isFile())
  }

  const first = new Set<string>()
  for (const path of outputs) if (first.size < limit && (await listed(path))) first.add(path)
  const rest: string[] = []
  const full = () => first.size + rest.length >= limit
  let level = [root]
  for (let depth = 0; depth <= 8 && level.length > 0 && !full(); depth++) {
    const next: string[] = []
    for (const dir of level) {
      if (full()) break
      for (const e of await entries(dir)) {
        const path = join(dir, e.name)
        if (e.isDirectory()) next.push(path)
        else if (e.isFile() && !first.has(path) && !full()) rest.push(path)
      }
    }
    level = next
  }
  return [...first, ...rest.sort(byPlace)]
}

function byPlace(a: string, b: string): number {
  const [x, y] = [a.split(sep), b.split(sep)]
  const i = x.findIndex((name, k) => name !== y[k])
  return (x[i] ?? '').localeCompare(y[i] ?? '')
}
