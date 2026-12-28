import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { withFolder } from './folder.js'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cord-folder-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
const fail = () => {
  throw new Error('CORE_NAME_TAKEN')
}

describe('the folder when saving a setup card', () => {
  it('creates a missing folder and keeps it after a successful save', () => {
    expect(withFolder(join(root, 'a/party'), () => existsSync(join(root, 'a/party')))).toBe(true)
    expect(existsSync(join(root, 'a/party'))).toBe(true)
  })
  it('after a failed save, removes only the folder it created and still throws', () => {
    expect(() => withFolder(join(root, 'a/b/party/'), fail)).toThrow('CORE_NAME_TAKEN')
    expect([existsSync(join(root, 'a')), existsSync(root)]).toEqual([false, true])
  })
  it('keeps folders that already existed or have something in them', () => {
    mkdirSync(join(root, 'old'))
    expect(() => withFolder(join(root, 'old'), fail)).toThrow()
    expect(() => withFolder(join(root, 'new'), () => (writeFileSync(join(root, 'new/x'), ''), fail()))).toThrow('CORE_NAME_TAKEN')
    expect([existsSync(join(root, 'old')), existsSync(join(root, 'new/x'))]).toEqual([true, true])
  })
})
