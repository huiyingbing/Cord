import lockupUrl from '../assets/cord-lockup.svg'
import { queuedChars } from '../lib/limit.js'
import { useStore, useT } from '../lib/store.js'
import { useTalk } from '../lib/talk.js'
import { Commands } from './Commands.js'
import { Composer } from './Composer.js'
import { OnceButton } from './OnceButton.js'
import { AssistantText, SendingRow, Timeline } from './Timeline.js'

export function Chat() {
  const t = useT()
  const view = useStore((s) => s.view)
  const { list, shown, act, send, sending, error, setError, commands } = useTalk(view)

  const hasMessages = !!view && (view.messages.length > 0 || sending.length > 0)
  const openPlan = view?.plans.filter((p) => p.status === 'open').at(-1)

  if (!view) return null
  return (
    <section className={`main ${hasMessages ? '' : 'hero'}`} aria-label={t('main.label')}>
      {hasMessages ? (
        <div className="messages" ref={list.ref} onScroll={list.onScroll}>
          <AssistantText text={t('main.greeting')} />
          <Timeline view={view} shown={shown} act={act} send={send} variant="main" />
          {sending.map((x) => (
            <SendingRow {...x} key={x.key} variant="main" />
          ))}
          <Commands key={view.conversation.id} list={commands} act={act} />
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
        onSend={send}
        error={error}
        setError={setError}
        queuedChars={queuedChars(view)}
        quick={
          view.runs.at(-1)?.status === 'stopped' ? (
            <OnceButton className="h-white" go={() => send(t('run.continue'))}>
              {t('run.continue')}
            </OnceButton>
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
