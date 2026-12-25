// Tracks agent processes so any left over from a crash are stopped at the next launch.

import { execFileSync } from 'node:child_process'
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

  killLeftovers(): number {
    let killed = 0
    for (const entry of this.read()) {
      let command = ''
      try {
        command = execFileSync('/bin/ps', ['-p', String(entry.pid), '-o', 'command='], { encoding: 'utf8' })
      } catch {
        continue
      }
      if (!command.includes(entry.name)) continue
      try {
        process.kill(entry.pid, 'SIGKILL')
        killed++
      } catch {}
    }
    this.write([])
    return killed
  }
}
