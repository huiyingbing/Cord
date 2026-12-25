import { readdirSync } from 'node:fs'
import { join } from 'node:path'

export function listFiles(root: string, limit: number): string[] {
  const found: string[] = []
  const visit = (dir: string, depth: number) => {
    if (depth > 8 || found.length >= limit) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (e) {
      if (depth === 0) throw e
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue
      const full = join(dir, e.name)
      if (e.isFile()) {
        if (found.length >= limit) return
        found.push(full)
      } else if (e.isDirectory()) visit(full, depth + 1)
    }
  }
  visit(root, 0)
  return found
}
