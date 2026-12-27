import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

function fixedDirs(): string[] {
  const home = homedir()
  return [
    join(home, '.local/bin'),
    join(home, '.npm-global/bin'),
    join(home, '.bun/bin'),
    join(home, '.volta/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin'
  ]
}

let shellDirs: string[] = []
let asked: Promise<void> | null = null

export function searchDirs(): string[] {
  return [...fixedDirs(), ...shellDirs]
}

export function askShellPath(shell = process.env.SHELL || userInfo().shell || '/bin/zsh', limitMs = 3000): Promise<void> {
  return (asked ??= new Promise((resolve) => {
    let out = ''
    const p = spawn(shell, ['-ilc', `printf '%s%s%s' __CORD_PATH__ "$PATH" __CORD_PATH__`], { env: cleanEnv(), stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    const timer = setTimeout(() => {
      if (p.pid && p.exitCode === null && p.signalCode === null) {
        try {
          process.kill(-p.pid, 'SIGKILL')
        } catch {}
      }
      p.stdout.destroy()
      resolve()
    }, limitMs)
    p.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      out = (out + chunk).slice(-100_000)
      const path = /__CORD_PATH__(.*?)__CORD_PATH__/s.exec(out)?.[1]
      if (path === undefined) return
      const fixed = fixedDirs()
      shellDirs = [...new Set(path.split(':'))].filter((dir) => dir.startsWith('/') && !fixed.includes(dir))
      p.stdout.destroy()
      resolve()
    })
    for (const end of ['error', 'close']) {
      p.on(end, () => {
        clearTimeout(timer)
        resolve()
      })
    }
  }))
}

export function findBinary(name: string, dirs = searchDirs()): string | null {
  for (const dir of dirs) {
    const file = join(dir, name)
    try {
      accessSync(file, constants.X_OK)
      return file
    } catch {}
  }
  return null
}

export async function locateBinary(name: string): Promise<string | null> {
  const found = findBinary(name)
  if (found || !asked) return found
  await asked
  return findBinary(name)
}

export function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
  const u = userInfo()
  return {
    HOME: u.homedir,
    USER: u.username,
    LOGNAME: u.username,
    SHELL: u.shell || '/bin/zsh',
    PATH: searchDirs().join(':'),
    TMPDIR: tmpdir(),
    LANG: 'en_US.UTF-8',
    NO_COLOR: '1',
    ...extra
  }
}
