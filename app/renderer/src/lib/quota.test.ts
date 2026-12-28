// Checks the Chinese interface text.

import { describe, expect, it } from 'vitest'
import type { QuotaWindow } from '../../../../contracts/engine.js'
import type { EngineState } from '../../../shared/ipc.js'
import { translate, type TextKey } from '../i18n/index.js'
import { percentUsed, planName, quotaRow, quotaShort, quotaStale, resetText } from './quota.js'

const zh = (key: TextKey, params?: Record<string, string | number>) => translate('zh', key, params)
const en = (key: TextKey, params?: Record<string, string | number>) => translate('en', key, params)
const NOW = 1_000_000_000_000
const after = (h: number, m = 0) => NOW + (h * 60 + m) * 60_000
const state = (patch: Partial<EngineState> = {}): EngineState => ({ engine: 'codex', installed: true, version: '1', loggedIn: true, plan: 'edu_plus', loginWaiting: false, ...patch })
const five = (usedPercent: number, resetsAt: number | null = after(1, 8)): QuotaWindow => ({ kind: 'five_hour', usedPercent, resetsAt })
const week = (usedPercent: number, resetsAt: number | null = after(50)): QuotaWindow => ({ kind: 'weekly', usedPercent, resetsAt })

describe('usage in the bottom-left corner', () => {
  it('shows the 5-hour and weekly limits with the percentage used and the 5-hour reset time', () => {
    expect(quotaRow(zh, state(), [week(20), five(35)], NOW)).toEqual({
      plan: 'Edu Plus',
      reset: '1h 8m 后恢复',
      bars: [{ kind: 'five_hour', pct: 35 }, { kind: 'weekly', pct: 20 }],
      note: null
    })
  })

  it('shows the weekly reset time once the weekly limit is used up', () => {
    expect(quotaRow(zh, state(), [five(0), week(100)], NOW).reset).toBe('2 天后恢复')
    expect(quotaRow(zh, state(), [five(0), week(99.8)], NOW).reset).toBe('1h 8m 后恢复')
  })

  it("when usage can't be shown, says why instead of drawing bars, and names the plan only if signed in", () => {
    const row = (s: EngineState | undefined, w: Parameters<typeof quotaRow>[2]) => quotaRow(zh, s, w, NOW)
    expect(row(state({ loggedIn: false }), null)).toEqual({ plan: null, reset: null, bars: [], note: '未登录' })
    expect(row(state({ installed: false, loggedIn: false }), null)).toEqual({ plan: null, reset: null, bars: [], note: '未安装' })
    expect(row(state(), 'loading')).toEqual({ plan: 'Edu Plus', reset: null, bars: [], note: '正在读取…' })
    expect(row(state(), null)).toEqual({ plan: 'Edu Plus', reset: null, bars: [], note: '暂时读不到' })
    expect(row(state(), [])).toMatchObject({ bars: [], note: '暂时读不到' })
    expect(row(undefined, undefined)).toEqual({ plan: null, reset: null, bars: [], note: '正在读取…' })
  })

  it('with only one limit, draws one bar with its own reset time', () => {
    expect(quotaRow(zh, state(), [week(20)], NOW)).toMatchObject({ reset: '2 天后恢复', bars: [{ kind: 'weekly', pct: 20 }] })
  })
})

describe('the percentage used', () => {
  it.each([[0, 0], [12.4, 12], [91.5, 91], [99.7, 99], [100, 100], [120, 100], [-3, 0]])('%d used shows as %i%%', (used, pct) => {
    expect(percentUsed(week(used))).toBe(pct)
  })

  it('the model menu shows weekly usage, or the reason when signed out', () => {
    expect(quotaShort(zh, state(), [five(35), week(20)])).toBe('已用 20%')
    expect(quotaShort(en, state(), [five(35)])).toBe('35% used')
    expect(quotaShort(zh, state({ loggedIn: false }), null)).toBe('未登录')
  })
})

describe('reset times', () => {
  it.each([
    [after(0, 5), '5m 后恢复', '5 分钟后恢复', 'Resets in 5m'],
    [after(3), '3h 后恢复', '3 小时后恢复', 'Resets in 3h'],
    [after(3, 55), '3h 55m 后恢复', '3 小时 55 分后恢复', 'Resets in 3h 55m'],
    [after(24), '1 天后恢复', '1 天后恢复', 'Resets in 1 day'],
    [after(96), '4 天后恢复', '4 天后恢复', 'Resets in 4 days'],
    [NOW + 1, '1m 后恢复', '1 分钟后恢复', 'Resets in 1m']
  ])('%d', (at, short, full, english) => {
    expect([resetText(zh, at, 'short', NOW), resetText(zh, at, 'full', NOW), resetText(en, at, 'short', NOW), resetText(en, at, 'full', NOW)]).toEqual([short, full, english, english])
  })

  it('shows nothing for a reset time that is unknown or has passed', () => {
    expect(resetText(zh, null, 'full')).toBeNull()
    expect(resetText(zh, NOW, 'short', NOW)).toBeNull()
  })

  it('figures are out of date once their reset time has passed', () => {
    expect(quotaStale({ codex: [five(80, NOW), week(20)] }, NOW)).toBe(true)
    expect(quotaStale({ codex: [five(80), week(20, null)], claude_code: 'loading' }, NOW)).toBe(false)
    expect(quotaStale({ claude_code: null }, NOW)).toBe(false)
  })
})

it('plan names', () => {
  expect([planName('codex', 'edu_plus'), planName('claude_code', 'max'), planName('claude_code', null), planName('codex', 'unknown')]).toEqual(['ChatGPT Edu Plus', 'Claude Max', 'Claude', 'ChatGPT'])
})
