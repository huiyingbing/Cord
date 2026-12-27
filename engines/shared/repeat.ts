import type { ApprovalRequest } from '../../contracts/engine.js'

export function markRepeats(): (request: ApprovalRequest) => ApprovalRequest {
  let asked = false
  return (request) => {
    if (request.kind === 'plan') return request
    const again = asked
    asked = true
    return again ? { ...request, again } : request
  }
}
