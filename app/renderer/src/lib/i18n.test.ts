// Checks the Chinese interface text as well as the English.

import { expect, it } from 'vitest'
import en from '../i18n/en.json'
import { translate } from '../i18n/index.js'

it('picks singular or plural in English and leaves Chinese alone', () => {
  const files = (language: 'zh' | 'en', n: number) => translate(language, 'run.workedFiles', { time: '14s', n })
  expect(files('en', 1)).toBe('Worked 14s · wrote 1 file')
  expect(files('en', 3)).toBe('Worked 14s · wrote 3 files')
  expect(files('zh', 1)).toBe('工作了 14s · 写好 1 份文件')

  const created = (count: number) => translate('en', 'activity.workspaceCreatedByUser', { name: 'Offsite', count })
  expect(created(1)).toBe('created Workspace “Offsite” with 1 work item')
  expect(created(6)).toBe('created Workspace “Offsite” with 6 work items')
  expect(translate('en', 'del.body', { count: 1 })).toBe('This deletes 1 work item and its chat from Cord, and can’t be undone. Files in the folder stay.')
  expect(translate('en', 'del.body', { count: 2 })).toBe('This deletes 2 work items and their chats from Cord, and can’t be undone. Files in the folder stay.')
  expect(translate('en', 'assistant.workspaceCreated', { name: 'Offsite', count: 1, first: 'Venue' })).toContain('is ready, with 1 work item. ')
})

it('keeps pipes and braces inside inserted names', () => {
  expect(translate('en', 'activity.statusChanged', { title: '{n|a|b}', status: 'Done' })).toBe('changed “{n|a|b}” to “Done”')
})

it('never uses "(s)" in English, and starts history sentences in lower case after a name', () => {
  const texts = Object.entries(en)
  expect(texts.filter(([, text]) => text.includes('(s)'))).toEqual([])
  const history = texts.filter(([key]) => key.startsWith('activity.') || key === 'records.wrote')
  expect(history.length).toBeGreaterThan(15)
  expect(history.filter(([, text]) => /^[A-Z]/.test(text))).toEqual([])
  expect(`You ${translate('en', 'activity.statusChanged', { title: 'Venue', status: 'Done' })}`).toBe('You changed “Venue” to “Done”')
})
