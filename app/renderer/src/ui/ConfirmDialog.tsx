import { useEffect, useState } from 'react'
import { isEscape, onBackdrop } from '../lib/dismiss.js'
import { explain } from '../lib/errors.js'
import { useT } from '../lib/store.js'

export function ConfirmDialog({ title, body, yes, danger, onYes, onNo }: { title: string; body: string; yes: string; danger?: boolean; onYes(): Promise<void>; onNo(): void }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => isEscape(e) && onNo()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onNo])
  return (
    <div className="overlay" style={{ zIndex: 45 }} onMouseDown={(e) => onBackdrop(e) && onNo()}>
      <div className="ask" role="alertdialog" aria-modal="true" aria-labelledby="ask-heading">
        <h2 id="ask-heading">{title}</h2>
        <div className="body">{body}</div>
        {error && <div className="inline-error">{error}</div>}
        <div className="btns">
          <button className="btn-cancel h-white" onClick={onNo}>
            {t('common.cancel')}
          </button>
          <button
            className={`btn-ok ${danger ? 'danger' : 'h-primary'}`}
            disabled={busy}
            autoFocus
            onClick={() => {
              setBusy(true)
              onYes().catch((e: unknown) => {
                setError(explain(t, e))
                setBusy(false)
              })
            }}
          >
            {yes}
          </button>
        </div>
      </div>
    </div>
  )
}
