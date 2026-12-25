import { useEffect, useState } from 'react'
import type { EngineId } from '../../../../contracts/engine.js'
import type { TextKey } from '../i18n/index.js'
import markUrl from '../assets/cord-mark.svg'
import { call } from '../lib/api.js'
import { explain } from '../lib/errors.js'
import { mainWindow, percentUsed } from '../lib/quota.js'
import { ENGINES, useStore, useT } from '../lib/store.js'
import { FolderIcon } from './icons.js'

type Step = 'welcome' | 'engines' | 'folder'

function Steps({ step }: { step: Step }) {
  const t = useT()
  const order: Step[] = ['welcome', 'engines', 'folder']
  const keys: Record<Step, TextKey> = { welcome: 'onb.step.welcome', engines: 'onb.step.engines', folder: 'onb.step.folder' }
  return (
    <ol className="steps" aria-label={t('onb.steps')}>
      {order.map((s) => (
        <li key={s} className={order.indexOf(s) <= order.indexOf(step) ? 'on' : ''}>
          <span className="bar" />
          <span className="label">{t(keys[s])}</span>
        </li>
      ))}
    </ol>
  )
}

export function Onboarding() {
  const [step, setStep] = useState<Step>('welcome')
  const [detecting, setDetecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const t = useT()
  const detect = useStore((s) => s.detect)
  const refreshQuota = useStore((s) => s.refreshQuota)

  async function startCheck() {
    setDetecting(true)
    setError(null)
    try {
      await detect()
      void refreshQuota()
      setStep('engines')
    } catch (e) {
      setError(explain(t, e))
    } finally {
      setDetecting(false)
    }
  }

  return (
    <div className="onb">
      <div className="onb-inner">
        <Steps step={step} />
        {step === 'welcome' && <Welcome busy={detecting} error={error} onStart={() => void startCheck()} />}
        {step === 'engines' && <EnginesStep onNext={() => setStep('folder')} />}
        {step === 'folder' && <FolderStep onBack={() => setStep('engines')} />}
      </div>
    </div>
  )
}

function Welcome({ busy, error, onStart }: { busy: boolean; error: string | null; onStart(): void }) {
  const t = useT()
  return (
    <section className="onb-card">
      <img src={markUrl} alt={t('onb.logoAlt')} />
      <h1 className="big">{t('onb.welcome.title')}</h1>
      <p>{t('onb.welcome.p1')}</p>
      <p>{t('onb.welcome.p2')}</p>
      <button className="btn-onb h-primary" disabled={busy} onClick={onStart}>
        {t('onb.welcome.start')}
      </button>
      {error && <div className="inline-error">{error}</div>}
    </section>
  )
}

export function EnginesStep({ onNext, nextLabel }: { onNext(): void; nextLabel?: string }) {
  const t = useT()
  const engines = useStore((s) => s.engines)
  const connected = (engines ?? []).filter((e) => e.loggedIn).length
  const hint = connected === 0 ? t('onb.needOne') : connected === 1 ? t('onb.oneConnected') : t('onb.bothConnected')
  return (
    <section className="engines-sec">
      <div className="head">
        <h1 className="mid">{t('onb.engines.title')}</h1>
        <p className="lead">{t('onb.engines.sub')}</p>
      </div>
      {ENGINES.map((engine, i) => (
        <EngineCard key={engine} engine={engine} last={i === ENGINES.length - 1} />
      ))}
      <div className="onb-next">
        <button className="btn-onb h-primary" disabled={connected === 0} onClick={onNext}>
          {nextLabel ?? t('onb.next')}
        </button>
        <span>{hint}</span>
      </div>
    </section>
  )
}

function EngineCard({ engine, last }: { engine: EngineId; last: boolean }) {
  const t = useT()
  const state = useStore((s) => s.engines?.find((e) => e.engine === engine))
  const quota = useStore((s) => s.quota[engine])
  const failed = useStore((s) => s.loginFailed[engine])
  const detect = useStore((s) => s.detect)
  const set = useStore((s) => s.set)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isCodex = engine === 'codex'
  const k = (suffix: string) => `onb.${engine}.${suffix}` as TextKey

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(explain(t, e))
    } finally {
      setBusy(false)
    }
  }

  let tag: { cls: string; text: string }
  let desc: string
  if (!state || !state.installed) {
    tag = { cls: 'todo', text: t('tag.notInstalled') }
    desc = t(k('notInstalled'))
  } else if (!state.loggedIn) {
    tag = { cls: 'warn', text: t('tag.notLoggedIn') }
    desc = t(k('notLoggedIn'))
  } else {
    tag = { cls: 'ok', text: t('tag.connected') }
    const w = Array.isArray(quota) ? mainWindow(quota) : null
    desc = !w
      ? t('onb.connected')
      : w.kind === 'weekly'
        ? t('onb.connected.used', { pct: percentUsed(w) })
        : `${t('onb.connected')} · ${t('quota.used', { pct: percentUsed(w) })}`
  }
  const waiting = !!state?.loginWaiting

  return (
    <div className="engine-card">
      <div className="top">
        <span className="engine-logo">{t(isCodex ? 'engine.codex.ini' : 'engine.claude_code.ini')}</span>
        <div className="names">
          <b>{t(isCodex ? 'engine.codex.cli' : 'engine.claude_code')}</b>
          <span>{t(k('desc'))}</span>
        </div>
        <span className={`chip ${tag.cls}`}>{tag.text}</span>
      </div>
      <div className="desc">{desc}</div>
      {state && !state.installed && (
        <div className="actions">
          <button className="btn-onb-sm h-primary" disabled={busy} onClick={() => void run(detect)}>
            {t('onb.redetect')}
          </button>
        </div>
      )}
      {state?.installed && !state.loggedIn && (
        <>
          <div className="actions">
            <button
              className="btn-onb-sm h-primary"
              disabled={busy || waiting}
              onClick={() =>
                void run(async () => {
                  set({ loginFailed: { ...useStore.getState().loginFailed, [engine]: false } })
                  await call('engines.login', { engine })
                })
              }
            >
              {waiting ? t('onb.loginWaiting') : t(k('login'))}
            </button>
            {waiting && (
              <button className="btn-onb-plain h-white" onClick={() => void run(() => call('engines.cancelLogin', { engine }))}>
                {t('common.cancel')}
              </button>
            )}
            {!waiting && engine === 'claude_code' && (
              <button className="btn-onb-plain h-white" disabled={busy} onClick={() => void run(detect)}>
                {t('onb.redetect')}
              </button>
            )}
          </div>
          {waiting && <div className="wait">{t(k('waitNote'))}</div>}
          {waiting && engine === 'claude_code' && <div className="wait">{t('onb.claude_code.pasteHint')}</div>}
          {failed && !waiting && <div className="wait">{t('onb.loginFailed')}</div>}
        </>
      )}
      {error && <div className="inline-error">{error}</div>}
      {last && <div className="note">{t('onb.loginNote')}</div>}
    </div>
  )
}

function FolderStep({ onBack }: { onBack(): void }) {
  const t = useT()
  const [folder, setFolder] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const set = useStore((s) => s.set)
  const openAssistant = useStore((s) => s.openAssistant)

  const [home, setHome] = useState<string | null>(null)

  useEffect(() => {
    void call('onboarding.suggestedFolder', undefined).then((s) => {
      setHome(s.home)
      setFolder((cur) => cur ?? s.path)
    }, (e: unknown) => setError(explain(t, e)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const shown = folder && home && folder.startsWith(home + '/') ? '~' + folder.slice(home.length) : folder

  async function enter() {
    if (!folder) return
    try {
      const settings = await call('onboarding.complete', { defaultFolder: folder })
      set({ settings })
      await openAssistant()
    } catch (e) {
      setError(explain(t, e))
    }
  }

  return (
    <section className="onb-card folder">
      <h1 className="mid">{t('onb.folder.title')}</h1>
      <p className="onb-folder-p">{t('onb.folder.p')}</p>
      <div className="folder-box">
        <FolderIcon />
        <span className={`path ${folder ? 'set' : ''}`}>{shown ?? t('onb.folder.none')}</span>
        <button className="h-white" onClick={() => void call('onboarding.pickFolder', undefined).then((p) => p && setFolder(p), (e: unknown) => setError(explain(t, e)))}>
          {t('onb.folder.pick')}
        </button>
      </div>
      <div className="onb-next">
        <button className="btn-onb h-primary" disabled={!folder} onClick={() => void enter()}>
          {t('onb.folder.enter')}
        </button>
        <button className="btn-onb-back h-plain" onClick={onBack}>
          {t('common.back')}
        </button>
      </div>
      {error && <div className="inline-error">{error}</div>}
    </section>
  )
}
