import { useEffect, useRef, useState } from 'react'
import { useT } from '../lib/store.js'
import { TickIcon } from './icons.js'

const DONE_MS = 1000

type Step = 'idle' | 'saving' | 'done'

export function useSave() {
  const [step, setStep] = useState<Step>('idle')
  const busy = useRef(false)

  useEffect(() => {
    if (step !== 'done') return
    const id = setTimeout(() => setStep('idle'), DONE_MS)
    return () => clearTimeout(id)
  }, [step])

  async function run(save: () => Promise<void>, onError: (e: unknown) => void) {
    if (busy.current) return
    busy.current = true
    setStep('saving')
    try {
      await save()
      setStep('done')
    } catch (e) {
      setStep('idle')
      onError(e)
    } finally {
      busy.current = false
    }
  }

  return { step, run, touch: () => setStep((s) => (s === 'done' ? 'idle' : s)) }
}

export function SaveButton({ step, onSave }: { step: Step; onSave(): void }) {
  const t = useT()
  return (
    <button className="btn-save h-primary" disabled={step !== 'idle'} onClick={onSave}>
      <span>{t('common.save')}</span>
      {step === 'done' && <TickIcon />}
    </button>
  )
}
