import type { EngineId } from '../../../../contracts/engine.js'
import claudeUrl from '../assets/agent-claude.svg'
import codexUrl from '../assets/agent-codex.svg'

export function AgentLogo({ engine, className }: { engine: EngineId; className: string }) {
  return (
    <span className={className} aria-hidden="true">
      <img src={engine === 'codex' ? codexUrl : claudeUrl} alt="" />
    </span>
  )
}
