// Checks the Chinese interface text as well as the English.

import { describe, expect, it } from 'vitest'
import type { WorkspaceView } from '../../../../contracts/workspace.js'
import { translate, type TextKey } from '../i18n/index.js'
import { nameTaken } from './names.js'

const zh = (key: TextKey, params?: Record<string, string | number>) => translate('zh', key, params)
const en = (key: TextKey, params?: Record<string, string | number>) => translate('en', key, params)
const ws = (id: string, name: string, hidden = false) => ({ workspace: { id, name, hidden }, items: [] }) as unknown as WorkspaceView

describe('what the card says about a name that is already taken', () => {
  const list = [ws('a', '年会筹备'), ws('b', 'Q4 Party', true)]
  it('for an exact match, a hidden Workspace, or a difference only in case or symbols', () => {
    expect(nameTaken(zh, list, ' 年会筹备 ', null)).toBe('已经有一个叫「年会筹备」的 Workspace，换个名字。')
    expect(nameTaken(zh, list, 'Q4 Party', null)).toBe('已经有一个叫「Q4 Party」的 Workspace（已隐藏），换个名字。')
    expect(nameTaken(zh, list, 'q4 party', null)).toBe('已经有一个叫「Q4 Party」的 Workspace（已隐藏），只差大小写或符号也算同名，换个名字。')
    expect(nameTaken(en, list, 'q4 party', null)).toBe('There’s already a hidden Workspace called “Q4 Party”. Names that differ only in case or symbols count as the same. Pick another name.')
    expect(nameTaken(en, list, '年会筹备', null)).toBe('There’s already a Workspace called “年会筹备”. Pick another name.')
  })
  it("allows a new name, an empty name and the Workspace's own name", () => {
    expect(nameTaken(zh, list, '团建', null)).toBeNull()
    expect(nameTaken(zh, list, '  ', null)).toBeNull()
    expect(nameTaken(zh, list, 'q4 PARTY', 'b')).toBeNull()
  })
})
