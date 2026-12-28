// Checks the Chinese interface text as well as the English.

import { expect, it } from 'vitest'
import type { Message } from '../../../../contracts/conversation.js'
import { translate, type TextKey } from '../i18n/index.js'
import { countChars } from '../../../../contracts/conversation.js'
import { limitHint as hint, queuedChars } from './limit.js'

const zh = (key: TextKey, params?: Record<string, string | number>) => translate('zh', key, params)
const en = (key: TextKey, params?: Record<string, string | number>) => translate('en', key, params)
const limitHint = (t: typeof zh, value: string, queued: number, session: boolean) => hint(t, countChars(value), queued, session)
const text = (n: number) => '字'.repeat(n)

it('allows exactly 50,000 characters, ignores surrounding whitespace, and counts an emoji as one', () => {
  expect(limitHint(zh, text(50_000), 0, false)).toBeNull()
  expect(limitHint(zh, `\n ${text(50_000)}  \n`, 0, false)).toBeNull()
  expect(limitHint(zh, '😀'.repeat(50_000), 0, false)).toBeNull()
  expect(limitHint(zh, text(50_001), 0, false)).toBe('一次最多 50,000 字，现在 50,001 字。长资料请存成文件放进工作文件夹，再把文件名告诉 Assistant。')
  expect(limitHint(zh, text(1_234_567), 0, true)).toBe('一次最多 50,000 字，现在 1,234,567 字。长资料请放进这个 Workspace 的文件夹，再用 @ 引用。')
})

it('counts queued messages too, unless this one is too long by itself, and stays quiet while the box is empty', () => {
  const user = (value: string, delivery: 'sent' | 'queued') => ({ author: 'user', text: value, delivery }) as Message
  const reply = { author: 'assistant', text: text(9_000) } as Message
  const queued = queuedChars({ messages: [user(text(40_000), 'sent'), reply, user(text(32_000), 'queued'), user(` ${text(300)} `, 'queued')] })
  expect(queued).toBe(32_300)
  expect(limitHint(zh, text(17_700), queued, true)).toBeNull()
  expect(limitHint(zh, text(17_701), queued, true)).toBe('一次最多 50,000 字，加上正在排队的消息一共 50,001 字。请减少内容，或者先撤回排着的消息。')
  expect(limitHint(zh, text(50_001), queued, false)).toContain('现在 50,001 字')
  expect(limitHint(zh, '  ', 60_000, false)).toBeNull()
})

it('in English', () => {
  expect(limitHint(en, text(50_001), 0, false)).toBe('Up to 50,000 characters at a time; this has 50,001. Save long material as a file in your working folder, then tell Assistant its name.')
  expect(limitHint(en, text(50_001), 0, true)).toBe('Up to 50,000 characters at a time; this has 50,001. Put long material in this Workspace’s folder, then mention it with @.')
  expect(limitHint(en, text(1), 50_000, true)).toBe('Up to 50,000 characters at a time; with queued messages this makes 50,001. Shorten it, or withdraw the queued messages first.')
})
