// Tracks agent processes so any left over from a crash are stopped at the next launch.

import { execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

interface Entry {
  pid: number
  name: string
}

export class PidRegistry {
  constructor(private readonly file: string) {}

  private read(): Entry[] {
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8')) as unknown
      return Array.isArray(data) ? (data as Entry[]).filter((e) => Number.isInteger(e.pid) && typeof e.name === 'string') : []
    } catch {
      return []
    }
  }

  private write(entries: Entry[]): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(entries))
  }

  add(pid: number | undefined, name: string): void {
    if (!pid) return
    this.write([...this.read().filter((e) => e.pid !== pid), { pid, name }])
  }

  remove(pid: number | undefined): void {
    if (!pid) return
    this.write(this.read().filter((e) => e.pid !== pid))
  }

  async killLeftovers(graceMs = 3000): Promise<number> {
    const left = this.read().filter((entry) => running(entry))
    this.write([])
    for (const { pid } of left) signal(pid, 'SIGTERM')
    for (const until = Date.now() + graceMs; left.some(running) && Date.now() < until; ) await sleep(50)
    for (const entry of left) if (running(entry)) signal(entry.pid, 'SIGKILL')
    return left.length
  }
}

function running({ pid, name }: Entry): boolean {
  try {
    return execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).includes(name)
  } catch {
    return false
  }
}

function signal(pid: number, name: 'SIGTERM' | 'SIGKILL'): void {
  try {
    process.kill(pid, name)
  } catch {}
}
