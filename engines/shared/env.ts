import { accessSync, constants } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

export function searchDirs(): string[] {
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
