import { mkdirSync, rmdirSync } from 'node:fs'
import { dirname } from 'node:path'

export function withFolder<T>(folder: string, save: () => T): T {
  const created = mkdirSync(folder, { recursive: true })
  try {
    return save()
  } catch (error) {
    if (created)
      try {
        for (let dir = folder.replace(/\/+$/, ''); dir.length >= created.length; dir = dirname(dir)) rmdirSync(dir)
      } catch {}
    throw error
  }
}
