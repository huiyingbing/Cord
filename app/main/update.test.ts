// Release notes come in English and Chinese.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { checkUpdate, isNewer, LATEST_FILENAME, packagePath } from './update.js'

let dir: string
const write = (value: unknown) => writeFileSync(join(dir, LATEST_FILENAME), typeof value === 'string' ? value : JSON.stringify(value))
const latest = { version: '0.2.0', file: 'Cord-0.2.0.dmg', notes: { zh: '改了什么', en: 'What changed' } }
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cord-update-'))
})

describe('checking for updates', () => {
  it('compares version numbers numerically', () => {
    expect(isNewer('0.10.0', '0.9.9')).toBe(true)
    expect(isNewer('1.0.0', '0.9.9')).toBe(true)
    expect(isNewer('0.1.0', '0.1.0')).toBe(false)
    expect(isNewer('0.1.9', '0.2.0')).toBe(false)
  })

  it('returns the version and notes for a newer release, and null for the same or an older one', () => {
    write(latest)
    expect(checkUpdate(dir, '0.1.0')).toEqual({ version: '0.2.0', notes: latest.notes })
    expect(checkUpdate(dir, '0.2.0')).toBeNull()
    expect(checkUpdate(dir, '0.3.0')).toBeNull()
  })

  it('gives a separate reason for no release, broken notes and a missing installer', () => {
    expect(() => checkUpdate(dir, '0.1.0')).toThrow('UPDATE_NOT_FOUND')
    write('{ half')
    expect(() => checkUpdate(dir, '0.1.0')).toThrow('UPDATE_UNREADABLE')
    write(latest)
    expect(() => packagePath(dir)).toThrow('UPDATE_NO_PACKAGE')
    writeFileSync(join(dir, latest.file), '')
    expect(packagePath(dir)).toBe(join(dir, latest.file))
  })

  it('packaging writes the same file name that is read here', () => {
    const script = readFileSync(join(import.meta.dirname, '../../scripts/package.mjs'), 'utf8')
    expect(script.match(/const latest = join\(out, '([^']+)'\)/)?.[1]).toBe(LATEST_FILENAME)
  })

  it("won't open files outside the folder or of another type", () => {
    for (const file of ['../x.dmg', '/tmp/x.dmg', 'x.app']) {
      write({ ...latest, file })
      expect(() => packagePath(dir)).toThrow('UPDATE_UNREADABLE')
    }
  })
})
