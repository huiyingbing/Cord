import { APPROVAL_MODES } from '../../../contracts/engine.js'
import { FAKE_ENGINE_CONTEXT } from '../../../tests/acceptance/helpers.js'

export function approvalContext() {
  return FAKE_ENGINE_CONTEXT.map(context => {
    const { modes, fallback } = APPROVAL_MODES[context.engine]
    return { ...context, defaultApprovalMode: fallback, approvalModes: modes.map(id => ({ id, label: id })) }
  })
}
