import { describe, expect, it } from 'vitest'
import type { Run } from '../../../../contracts/conversation.js'
import type { QuotaWindow } from '../../../../contracts/engine.js'
import { signedOutAt, stopCard, usedUp, type AgentFacts } from './agent.js'

const NOW = 100_000
const run = (patch: Partial<Run> = {}): Run => ({
  id: 'r', conversationId: 'c', engine: 'claude_code', model: 'm', attempt: 1, status: 'failed', errorKind: 'not_logged_in',
  userMessageIds: [], replyMessageId: 'p', startedAt: 1000, endedAt: 2000, ...patch
})
const quota = (usedPercent: number, resetsAt: number | null = NOW + 1): QuotaWindow[] => [{ kind: 'weekly', usedPercent, resetsAt }]
const state = (patch: Partial<NonNullable<AgentFacts['state']>> = {}) => ({
  engine: 'claude_code' as const, installed: true, version: '1', loggedIn: true, plan: null, loginWaiting: false, ...patch
})
const facts = (patch: Partial<AgentFacts> = {}): AgentFacts => ({
  state: state(), windows: quota(20), checkedAt: 500, loginAt: 0, quotaAt: 0, openedAt: 100, ...patch
})
const same = (r: Partial<Run>, f: Partial<AgentFacts> = {}) => stopCard(run(r), 'claude_code', facts(f), NOW)
const switched = (r: Partial<Run>, f: Partial<AgentFacts> = {}) => stopCard(run(r), 'codex', facts({ state: state({ engine: 'codex' }), ...f }), NOW)

describe('which card an interrupted turn shows', () => {
  it('shows no card for a finished turn, and says when one was interrupted', () => {
    for (const status of ['running', 'stopping', 'stopped', 'completed'] as const) expect(same({ status, errorKind: null })).toBeNull()
    expect(same({ status: 'interrupted', errorKind: null })).toBe('interrupted')
    expect(same({ errorKind: null })).toBe('crashed')
  })

  it('signed out: needs evidence newer than the turn, even if an earlier check said signed in', () => {
    expect(same({})).toBe('not_logged_in')
    expect(same({}, { checkedAt: 3000 })).toBe('not_logged_in')
    expect(same({}, { checkedAt: 3000, state: state({ loggedIn: false }) })).toBe('not_logged_in')
    expect(same({}, { loginAt: 1500 })).toBe('not_logged_in')
    expect(same({}, { checkedAt: 3000, loginAt: 3000 })).toBe('connected')
    expect(same({}, { loginAt: 3000, checkedAt: 4000, state: state({ loggedIn: false }) })).toBe('not_logged_in')
  })

  it('after a restart, follows the new check and keeps the original reason until it finishes', () => {
    expect(same({}, { openedAt: 5000, checkedAt: 5100 })).toBe('connected')
    expect(same({}, { openedAt: 5000, checkedAt: 5100, state: state({ loggedIn: false }) })).toBe('not_logged_in')
    expect(same({}, { openedAt: 5000, checkedAt: 0, state: undefined, windows: undefined })).toBe('not_logged_in')
  })

  it('not installed: clears once a new check finds the agent, or changes to signed out', () => {
    const kind = { errorKind: 'not_installed' as const }
    expect(same(kind)).toBe('not_installed')
    expect(same(kind, { checkedAt: 3000 })).toBe('connected')
    expect(same(kind, { checkedAt: 3000, state: state({ installed: false, loggedIn: false }) })).toBe('not_installed')
    expect(same(kind, { checkedAt: 3000, state: state({ loggedIn: false }) })).toBe('not_logged_in')
  })

  it("out of usage: clears only once usage has recovered, not when it can't be read or is still full", () => {
    const kind = { errorKind: 'quota_exhausted' as const }
    expect(same(kind)).toBe('quota_exhausted')
    expect(same(kind, { windows: quota(100), quotaAt: 3000 })).toBe('quota_exhausted')
    expect(same(kind, { windows: null, openedAt: 5000 })).toBe('quota_exhausted')
    expect(same(kind, { windows: 'loading', openedAt: 5000 })).toBe('quota_exhausted')
    expect(same(kind, { quotaAt: 3000 })).toBe('connected')
    expect(same(kind, { openedAt: 5000 })).toBe('connected')
  })

  it('network, provider, crash, busy and interrupted: keeps its own reason unless the agent turns out to be signed out', () => {
    for (const errorKind of ['network', 'provider_error', 'crashed', 'session_in_use'] as const) {
      expect(same({ errorKind })).toBe(errorKind)
      expect(same({ errorKind }, { checkedAt: 3000, loginAt: 3000 })).toBe(errorKind)
      expect(same({ errorKind }, { windows: quota(100) })).toBe(errorKind)
      expect(same({ errorKind }, { checkedAt: 3000, state: state({ loggedIn: false }) })).toBe('not_logged_in')
      expect(same({ errorKind }, { checkedAt: 500, state: state({ loggedIn: false }) })).toBe(errorKind)
      expect(switched({ errorKind })).toBe('connected')
    }
    expect(switched({ status: 'interrupted', errorKind: null })).toBe('connected')
  })

  it('after switching agents, judges the new one, treats unreadable usage as available, and waits for its check', () => {
    expect(switched({})).toBe('connected')
    expect(switched({}, { state: state({ loggedIn: false }) })).toBe('not_logged_in')
    expect(switched({ errorKind: 'quota_exhausted' }, { state: state({ installed: false, loggedIn: false }) })).toBe('not_installed')
    expect(switched({}, { windows: quota(100) })).toBe('quota_exhausted')
    expect(switched({}, { windows: null })).toBe('connected')
    expect(switched({ errorKind: 'quota_exhausted' }, { state: undefined })).toBe('quota_exhausted')
  })

  it('a message that is too long keeps asking for less text, whichever agent is selected', () => {
    expect(same({ errorKind: 'context_too_long' })).toBe('context_too_long')
    expect(switched({ errorKind: 'context_too_long' })).toBe('context_too_long')
  })

  it('usage no longer counts as used up once the reset time has passed', () => {
    expect(usedUp(quota(100, null), NOW)).toBe(true)
    expect(usedUp(quota(100, NOW), NOW)).toBe(false)
    expect(usedUp([{ kind: 'five_hour', usedPercent: 100, resetsAt: NOW + 1 }, ...quota(10)], NOW)).toBe(true)
    expect(usedUp(null, NOW)).toBe(false)
  })
})

describe('switching to an agent that recently stopped because it was signed out', () => {
  const codex = state({ engine: 'codex' })
  const card = (f: Partial<AgentFacts>, lost: number) => stopCard(run({ errorKind: 'quota_exhausted' }), 'codex', facts({ state: codex, ...f }), NOW, lost)

  it('needs evidence newer than that stop, even if a check said signed in', () => {
    expect(card({}, 0)).toBe('connected')
    expect(card({ checkedAt: 1800 }, 1500)).toBe('not_logged_in')
    expect(card({ loginAt: 1800 }, 1500)).toBe('connected')
    expect(card({ openedAt: 1800 }, 1500)).toBe('connected')
  })

  it("looks only at that agent's latest turn", () => {
    const lost = run({ id: 'a', engine: 'codex', endedAt: 1500 })
    expect(signedOutAt([lost, run({ id: 'b' })], 'codex')).toBe(1500)
    expect(signedOutAt([lost, run({ id: 'b', engine: 'codex', status: 'completed', errorKind: null })], 'codex')).toBe(0)
    expect(signedOutAt([], 'codex')).toBe(0)
  })
})
