import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createPrefs } from './prefs.js'

it('follows the system language until one is chosen, and treats a broken file as not chosen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cord-prefs-'))
  const prefs = createPrefs(dir, 'zh')
  expect(prefs.language()).toBe('zh')
  prefs.setLanguage('en')
  expect(prefs.language()).toBe('en')
  expect(createPrefs(dir, 'zh').language()).toBe('en')
  writeFileSync(join(dir, 'prefs.json'), '{"language":"fr"}')
  expect(createPrefs(dir, 'zh').language()).toBe('zh')
})

it('remembers pane widths and the sidebar separately from the language, ignoring bad widths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cord-prefs-'))
  const prefs = createPrefs(dir, 'zh')
  expect(prefs.panes()).toBeUndefined()
  prefs.setPanes({ left: 300, right: 500, leftOpen: false })
  prefs.setLanguage('en')
  const again = createPrefs(dir, 'zh')
  expect(again.panes()).toEqual({ left: 300, right: 500, leftOpen: false })
  expect(again.language()).toBe('en')
  writeFileSync(join(dir, 'prefs.json'), '{"language":"en","panes":{"left":"wide"}}')
  expect(createPrefs(dir, 'zh').panes()).toBeUndefined()
  expect(createPrefs(dir, 'zh').language()).toBe('en')
})

it('remembers collapsed Workspaces, expands all by default, and drops only a bad entry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cord-prefs-'))
  const prefs = createPrefs(dir, 'zh')
  expect(prefs.folded()).toEqual([])
  prefs.setPanes({ left: 300, right: 500, leftOpen: true })
  prefs.setFolded(['w1', 'w2'])
  expect(createPrefs(dir, 'zh').folded()).toEqual(['w1', 'w2'])
  expect(createPrefs(dir, 'zh').panes()).toEqual({ left: 300, right: 500, leftOpen: true })
  prefs.setFolded([])
  expect(createPrefs(dir, 'zh').folded()).toEqual([])
  writeFileSync(join(dir, 'prefs.json'), '{"language":"en","panes":{"left":300,"right":500,"leftOpen":true},"folded":"w1"}')
  expect(createPrefs(dir, 'zh').folded()).toEqual([])
  expect(createPrefs(dir, 'zh').panes()).toEqual({ left: 300, right: 500, leftOpen: true })
})

it('merges model names per agent, writes only when something changed, and drops only a bad entry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cord-prefs-'))
  const prefs = createPrefs(dir, 'zh')
  expect(prefs.modelNames()).toEqual({})
  prefs.addModelNames('claude_code', [{ id: 'opus', label: 'Opus 5.4' }, { id: 'haiku', label: 'Haiku 5.5' }])
  prefs.addModelNames('codex', [{ id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' }])
  prefs.addModelNames('claude_code', [{ id: 'opus', label: 'Opus 5.5' }])
  const names = { claude_code: { opus: 'Opus 5.5', haiku: 'Haiku 5.5' }, codex: { 'gpt-6.2-astra': 'GPT-6.2-Astra' } }
  expect(createPrefs(dir, 'zh').modelNames()).toEqual(names)
  writeFileSync(join(dir, 'prefs.json'), '{"language":"en"}')
  prefs.addModelNames('claude_code', [{ id: 'opus', label: 'Opus 5.5' }])
  expect(createPrefs(dir, 'zh').modelNames()).toEqual({})
  writeFileSync(join(dir, 'prefs.json'), '{"language":"en","modelNames":{"claude_code":["opus"]}}')
  expect(createPrefs(dir, 'zh').modelNames()).toEqual({})
  expect(createPrefs(dir, 'zh').language()).toBe('en')
})
