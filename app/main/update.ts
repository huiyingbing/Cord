import { accessSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { z } from 'zod'
import type { UpdateResult } from '../shared/ipc.js'

export const LATEST_FILENAME = 'latest.json'
const Version = z.string().regex(/^\d+\.\d+\.\d+$/)
const Latest = z.object({
  version: Version,
  file: z.string().refine((f) => f.endsWith('.dmg') && basename(f) === f),
  notes: z.object({ zh: z.string().min(1), en: z.string().min(1) })
})

export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]]
  const i = x.findIndex((n, k) => n !== y[k])
  return i !== -1 && x[i]! > y[i]!
}

function read(dir: string) {
  let text: string
  try {
    text = readFileSync(join(dir, LATEST_FILENAME), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('UPDATE_NOT_FOUND')
    throw error
  }
  try {
    return Latest.parse(JSON.parse(text))
  } catch {
    throw new Error('UPDATE_UNREADABLE')
  }
}

export function checkUpdate(dir: string, current: string): UpdateResult {
  const latest = read(dir)
  return isNewer(latest.version, current) ? { version: latest.version, notes: latest.notes } : null
}

export function packagePath(dir: string): string {
  const path = join(dir, read(dir).file)
  try {
    accessSync(path)
  } catch {
    throw new Error('UPDATE_NO_PACKAGE')
  }
  return path
}
