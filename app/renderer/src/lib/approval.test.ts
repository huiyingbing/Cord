// Checks the Chinese interface text as well as the English.

import { expect, it } from 'vitest'
import { APPROVAL_MODES, ApprovalRequest } from '../../../../contracts/engine.js'
import { translate, type TextKey } from '../i18n/index.js'
import { actualApproval, approvalDesc, approvalLabel, approvalModes, approvalNotes } from './approval.js'

it("shows the agent's own default when the saved mode isn't one of its modes", () => {
  expect(actualApproval('codex', 'read_only')).toBe('read_only')
  expect(actualApproval('codex', null)).toBe('ask')
  expect(actualApproval('codex', 'default')).toBe('ask')
  expect(actualApproval('claude_code', 'ask')).toBe('manual')
})

it('every mode has a name and description in both languages', () => {
  for (const language of ['zh', 'en'] as const) {
    const t: Parameters<typeof approvalLabel>[0] = (key, params) => translate(language, key, params)
    for (const engine of ['codex', 'claude_code'] as const) {
      expect(approvalModes(engine)).toEqual(APPROVAL_MODES[engine].modes)
      for (const mode of approvalModes(engine)) {
        expect(approvalLabel(t, engine, mode), mode).toBeTruthy()
        expect(approvalDesc(t, engine, mode), mode).toBeTruthy()
      }
    }
  }
})

it('every kind of approval card has a title in both languages', () => {
  const title = (language: 'zh' | 'en', kind: string) => translate(language, `approve.${kind}` as TextKey, { engine: 'Claude Code' })
  for (const language of ['zh', 'en'] as const)
    for (const kind of ApprovalRequest.shape.kind.options) expect(title(language, kind), kind).toMatch(/^Claude Code ./)
  expect(title('zh', 'plan')).toBe('Claude Code 写好了计划，等你批准')
  expect(title('en', 'plan')).toBe('Claude Code has a plan ready for your approval')
})

it('suggests changing the mode from the second request in a turn, except for modes that rarely ask and for plans', () => {
  const ask = { requestId: 'q', kind: 'command' as const, summary: '', paths: [], command: null }
  const hint = (engine: 'codex' | 'claude_code', mode: string, request: ApprovalRequest) => approvalNotes(engine, mode, mode, true, request).hint
  const on = (engine: 'codex' | 'claude_code') => approvalModes(engine).filter((mode) => hint(engine, mode, { ...ask, again: true }))
  expect(on('claude_code')).toEqual(['manual', 'acceptEdits', 'plan'])
  expect(on('codex').sort()).toEqual(['ask', 'read_only'])
  expect(hint('claude_code', 'manual', ask)).toBeNull()
  expect(hint('claude_code', 'plan', { ...ask, kind: 'plan', again: true })).toBeNull()
  expect(hint('codex', 'default', { ...ask, again: true })).toBe('approve.hint')
  expect(translate('zh', 'approve.hint')).toBe('不想每次都确认？可以在输入框下方更换审批方式，后面的步骤马上按新的来。')
  expect(translate('en', 'approve.hint')).toBe('Don’t want to confirm every time? Change the approval mode below the input. It applies from the next step.')
  expect(hint('codex', 'read_only', { ...ask, again: true, locked: true })).toBe('approve.hintNext')
  expect(approvalNotes('claude_code', 'manual', 'manual', false, { ...ask, again: true })).toEqual({ why: 'approve.sub', hint: null })
  expect(translate('zh', 'approve.hintNext')).toBe('不想每次都确认？可以在输入框下方更换审批方式，从下一条消息开始生效。')
})

it('after the mode changes, the open card says this step still follows the previous one and drops the suggestion', () => {
  const ask = { requestId: 'q', kind: 'command' as const, summary: '', paths: [], command: null, again: true }
  expect(approvalNotes('claude_code', 'manual', 'auto', true, ask)).toEqual({ why: 'approve.subOld', hint: null })
  expect(approvalNotes('claude_code', 'manual', 'manual', true, ask)).toEqual({ why: 'approve.sub', hint: 'approve.hint' })
  expect(approvalNotes('claude_code', 'manual', 'auto', false, ask).why).toBe('approve.subOld')
  expect(approvalNotes('claude_code', 'manual', null, false, ask).why).toBe('approve.sub')
  expect(approvalNotes('codex', 'ask', 'default', true, ask).why).toBe('approve.sub')
  expect(translate('zh', 'approve.subOld', { mode: '每次都问' })).toBe('这一步还是按你换之前的「每次都问」来问的，新选的审批方式最晚从下一条消息开始用。')
})
