// Checks the Chinese interface text.

import { describe, expect, it } from 'vitest'
import type { EngineCapabilities, EngineId } from '../../../../contracts/engine.js'
import type { EngineState } from '../../../shared/ipc.js'
import { translate, type TextKey } from '../i18n/index.js'
import { cardSpot, firstReady, pickerNote } from './picker.js'

const zh = (key: TextKey, params?: Record<string, string | number>) => translate('zh', key, params)
const state = (engine: EngineId, patch: Partial<EngineState> = {}): EngineState => ({ engine, installed: true, version: '1', loggedIn: true, plan: null, loginWaiting: false, ...patch })
const caps = (engine: EngineId): EngineCapabilities => ({
  engine, canReadQuota: true, canApproveMidTurn: true, canSteer: false, models: [{ id: 'm1', label: 'M 1', description: null, efforts: [], defaultEffort: null }],
  defaultModel: 'm1', approvalModes: [], defaultApprovalMode: 'ask', efforts: []
})

describe('whether the model picker offers any models', () => {
  it('shows only the reason when the agent is missing or signed out, even with models from an earlier read', () => {
    expect(pickerNote(zh, state('codex', { installed: false, loggedIn: false }), caps('codex'))).toBe('未安装，请先安装，再到设置里重新检测。')
    expect(pickerNote(zh, state('codex', { loggedIn: false }), caps('codex'))).toBe('未登录，请先在设置里登录。')
  })

  it('lists models once they have loaded, and tells loading apart from unreadable', () => {
    expect(pickerNote(zh, state('codex'), caps('codex'))).toBeNull()
    expect(pickerNote(zh, state('codex'), undefined)).toBe('正在读取…')
    expect(pickerNote(zh, state('codex'), null)).toBe('暂时读不到')
    expect(pickerNote(zh, state('codex'), { ...caps('codex'), models: [] })).toBe('暂时读不到')
    expect(pickerNote(zh, undefined, caps('codex'))).toBeNull()
    expect(pickerNote(zh, undefined, null)).toBe('正在读取…')
  })

  it('a new work item starts with an agent that works, Claude Code first, and with Claude Code when none does', () => {
    const both = { codex: caps('codex'), claude_code: caps('claude_code') }
    const states = (codex: boolean, claude: boolean) => [state('codex', { loggedIn: codex }), state('claude_code', { loggedIn: claude })]
    expect(firstReady(states(true, true), both)).toBe('claude_code')
    expect(firstReady(states(true, false), both)).toBe('codex')
    expect(firstReady(states(true, true), { codex: caps('codex'), claude_code: null })).toBe('codex')
    expect(firstReady(states(false, false), both)).toBe('claude_code')
    expect(firstReady(null, both)).toBe('claude_code')
  })
})

describe('where the model picker opens', () => {
  const view = { width: 1440, height: 900 }
  const box = (spot: ReturnType<typeof cardSpot>, height: number) => {
    const total = spot.list + 60
    const top = spot.top ?? height - spot.bottom! - total
    return { top, bottom: top + total }
  }

  it('opens 4 below the field, left-aligned, with a list up to 320 high', () => {
    expect(cardSpot({ top: 300, bottom: 336, left: 500 }, view)).toEqual({ left: 500, top: 340, list: 320 })
  })

  it('shortens the list before leaving the window', () => {
    const spot = cardSpot({ top: 500, bottom: 536, left: 500 }, { width: 1240, height: 800 })
    expect(spot).toEqual({ left: 500, top: 540, list: 192 })
    expect(box(spot, 800).bottom).toBeLessThanOrEqual(792)
  })

  it("opens above only when two models don't fit below", () => {
    expect(cardSpot({ top: 484, bottom: 520, left: 500 }, { width: 1240, height: 720 })).toEqual({ left: 500, top: 524, list: 128 })
    expect(cardSpot({ top: 485, bottom: 521, left: 500 }, { width: 1240, height: 720 })).toEqual({ left: 500, bottom: 239, list: 320 })
  })

  it('stays inside the smallest window wherever the field is', () => {
    for (let top = 60; top <= 660; top += 20)
      for (const left of [0, 300, 1100]) {
        const spot = cardSpot({ top, bottom: top + 36, left }, { width: 1240, height: 720 })
        const at = box(spot, 720)
        expect(at.top).toBeGreaterThanOrEqual(8)
        expect(at.bottom).toBeLessThanOrEqual(712)
        expect(spot.left).toBeGreaterThanOrEqual(8)
        expect(spot.left + 348).toBeLessThanOrEqual(1232)
        expect(spot.list).toBeGreaterThanOrEqual(128)
      }
  })
})
