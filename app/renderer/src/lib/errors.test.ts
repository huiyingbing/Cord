import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { translate, type TextKey } from '../i18n/index.js'
import { explain, failKey } from './errors.js'

const remote = (text: string) => new Error(`Error invoking remote method 'cord:invoke': Error: ${text}`)

describe('error messages shown to people', () => {
  it('has a message for each common error', () => {
    expect(failKey(remote('CORE_CONVERSATION_BUSY'))).toBe('fail.busy')
    expect(failKey(remote('CORE_WORK_ITEM_NOT_FOUND'))).toBe('fail.gone')
    expect(failKey(remote("EACCES: permission denied, mkdir '/Volumes/x'"))).toBe('fail.permission')
    expect(failKey(remote("ENOENT: no such file or directory, open '/a/b'"))).toBe('fail.missing')
    expect(failKey(remote('ENOSPC: no space left on device, write'))).toBe('fail.diskFull')
    expect(failKey(new Error('SqliteError: database or disk is full'))).toBe('fail.diskFull')
    expect(failKey(remote('CORE_BACKUP_INVALID'))).toBe('data.backup.invalid')
    expect(failKey(remote('REF_NOT_IN_FOLDER'))).toBe('fail.refFolder')
    expect(failKey('something odd')).toBe('fail.other')
  })

  it('never shows an internal code for any core error, in either language', () => {
    const codes = new Set<string>()
    const root = join(import.meta.dirname, '../../../../core')
    for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue
      for (const m of readFileSync(join(root, name), 'utf8').matchAll(/new Error\(['`](CORE_[A-Z_]+)/g)) codes.add(m[1]!)
    }
    expect(codes.size).toBeGreaterThan(15)
    for (const language of ['zh', 'en'] as const)
      for (const code of codes) expect(explain((key: TextKey) => translate(language, key), remote(code))).not.toMatch(/CORE_|Error/)
  })
})
