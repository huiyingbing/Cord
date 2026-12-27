import type { Step } from '../../../../contracts/engine.js'
import { useT } from '../lib/store.js'
import { CheckIcon, CircleIcon, Spinner } from './icons.js'

export function Steps({ steps, running }: { steps: Step[]; running: boolean }) {
  const t = useT()
  return (
    <div className="step-list" role="list" aria-label={t('steps.label')}>
      {steps.map((s, i) => {
        const now = s.status === 'in_progress' && running
        return (
          <div key={i} role="listitem" className={now ? 'now' : undefined}>
            <span className="icon">
              {s.status === 'done' ? <CheckIcon label={t('steps.done')} /> : now ? <Spinner size={12} color="var(--ink)" label={t('steps.now')} /> : <CircleIcon label={t('steps.wait')} />}
            </span>
            <span className="text">{s.text}</span>
          </div>
        )
      })}
    </div>
  )
}
