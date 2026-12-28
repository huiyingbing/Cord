import { resolveWorkApproval } from '../../../../contracts/conversation.js'
import { APPROVAL_MODES, type ApprovalRequest, type EngineId } from '../../../../contracts/engine.js'
import type { TextKey } from '../i18n/index.js'
import type { T } from './store.js'

const byEngine: Record<EngineId, { modes: readonly string[]; fallback: string }> = APPROVAL_MODES

export const approvalModes = (engine: EngineId): readonly string[] => byEngine[engine].modes

export const actualApproval = (engine: EngineId, mode: string | null): string =>
  resolveWorkApproval(mode, byEngine[engine].modes.map((id) => ({ id })), byEngine[engine].fallback)!

export const approvalLabel = (t: T, engine: EngineId, mode: string | null): string => t(`approval.${actualApproval(engine, mode)}` as TextKey)
export const approvalDesc = (t: T, engine: EngineId, mode: string | null): string => t(`approval.${actualApproval(engine, mode)}.desc` as TextKey)

const ASKS_LEAST = ['auto', 'auto_review']

export function approvalNotes(engine: EngineId, mode: string, now: string | null, here: boolean, request: ApprovalRequest): { why: TextKey; hint: TextKey | null } {
  const used = actualApproval(engine, mode)
  if (actualApproval(engine, now) !== used) return { why: 'approve.subOld', hint: null }
  const hints = here && !!request.again && request.kind !== 'plan' && !ASKS_LEAST.includes(used)
  return { why: 'approve.sub', hint: hints ? (request.locked ? 'approve.hintNext' : 'approve.hint') : null }
}
