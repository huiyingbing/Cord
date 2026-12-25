import { useLayoutEffect, useRef, useState } from 'react'
import lockupUrl from '../assets/cord-lockup.svg'
import { call } from '../lib/api.js'
import { explain } from '../lib/errors.js'
import { queuedChars } from '../lib/limit.js'
import { useStore, useT } from '../lib/store.js'
import { Composer } from './Composer.js'
import { AssistantText, Timeline } from './Timeline.js'

export function Chat() {
  const t = useT()
  const view = useStore((s) => s.view)
  const [error, setError] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  const hasMessages = !!view && view.messages.length > 0
  const openPlan = view?.plans.filter((p) => p.status === 'open').at(-1)

  useLayoutEffect(() => {
    const el = listRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  })

  async function act(action: () => Promise<unknown>): Promise<boolean> {
    setError(null)
    try {
      await action()
      return true
    } catch (e) {
      setError(explain(t, e))
      return false
    }
  }

  if (!view) return null
  return (
    <section className={`main ${hasMessages ? '' : 'hero'}`} aria-label={t('main.label')}>
      {hasMessages ? (
        <div
          className="messages"
          ref={listRef}
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
          }}
        >
          <AssistantText text={t('main.greeting')} />
          <Timeline view={view} act={act} variant="main" />
        </div>
      ) : (
        <div className="hero-head">
          <h1>
            <img src={lockupUrl} alt="cord" />
          </h1>
          <div>{t('main.tagline')}</div>
        </div>
      )}
      <Composer
        conversation={view.conversation}
        onSend={(text) => {
          stick.current = true
          return act(() => call('message.send', { conversationId: view.conversation.id, text }))
        }}
        error={error}
        setError={setError}
        queuedChars={queuedChars(view)}
        quick={
          view.runs.at(-1)?.status === 'stopped' ? (
            <button className="h-white" onClick={() => void act(() => call('message.send', { conversationId: view.conversation.id, text: t('run.continue') }))}>
              {t('run.continue')}
            </button>
          ) : openPlan ? (
            <button className="h-white" onClick={() => useStore.getState().set({ card: { kind: 'plan', planId: openPlan.id } })}>
              {t('plan.open')}
            </button>
          ) : undefined
        }
      />
    </section>
  )
}
