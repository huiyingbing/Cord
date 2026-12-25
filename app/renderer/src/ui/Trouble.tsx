import { Component, type ReactNode } from 'react'
import { call } from '../lib/api.js'
import { useT } from '../lib/store.js'

function TroubleDialog({ title, body }: { title: string; body: string }) {
  const t = useT()
  return (
    <div className="overlay">
      <div className="ask" role="alertdialog" aria-modal="true" aria-labelledby="trouble-heading">
        <h2 id="trouble-heading">{title}</h2>
        <div className="body">{body}</div>
        <div className="btns">
          <button className="btn-cancel h-white" onClick={() => void call('app.quit', undefined)}>
            {t('broken.quit')}
          </button>
          <button className="btn-ok h-primary" autoFocus onClick={() => window.location.reload()}>
            {t('crash.reload')}
          </button>
        </div>
      </div>
    </div>
  )
}

export function StartFailed({ text }: { text: string }) {
  return <TroubleDialog title={useT()('start.title')} body={text} />
}

function Crashed() {
  const t = useT()
  return <TroubleDialog title={t('crash.title')} body={t('crash.body')} />
}

export class CrashGuard extends Component<{ children: ReactNode }, { crashed: boolean }> {
  override state = { crashed: false }
  static getDerivedStateFromError() {
    return { crashed: true }
  }
  override render() {
    return this.state.crashed ? <Crashed /> : this.props.children
  }
}
