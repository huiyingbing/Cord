import type { ApprovalRequest } from '../../contracts/engine.js'

export function markAsks(): (request: ApprovalRequest, approvalMode: string) => ApprovalRequest {
  let asked = false
  return (request, approvalMode) => {
    const marked = { ...request, approvalMode }
    if (request.kind === 'plan') return marked
    const again = asked
    asked = true
    return again ? { ...marked, again } : marked
  }
}
