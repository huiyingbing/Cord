import { useEffect, useState } from 'react'
import type { ConversationView, Message, Run } from '../../../../contracts/conversation.js'
import type { ApprovalRequest, EngineId } from '../../../../contracts/engine.js'
import type { Artifact, Reminder } from '../../../../contracts/workspace.js'
import type { TextKey } from '../i18n/index.js'
import markUrl from '../assets/cord-mark.svg'
import { signedBack, signedOutAt, stopCard, stopKind } from '../lib/agent.js'
import { call } from '../lib/api.js'
import { approvalLabel } from '../lib/approval.js'
import { engineName, useStore, useT, type T } from '../lib/store.js'
import { UserText } from './FileRefs.js'
import { ClockIcon, FileIcon, RefreshIcon } from './icons.js'

export type Act = (action: () => Promise<unknown>) => Promise<unknown>
export type Variant = 'main' | 'session'

export function AssistantText({ text, loading, copy }: { text: string; loading?: boolean; copy?: boolean }) {
  const t = useT()
  return (
    <div className="msg-a">
      <img src={markUrl} alt="" />
      <div className="body">
        <div className="who">{t('left.assistant')}</div>
        <div className={`text ${loading ? 'loading' : ''}`}>{text}</div>
        {copy && <CopyButton text={text} />}
      </div>
    </div>
  )
}

function SessionAssistant({ text }: { text: string }) {
  const t = useT()
  return (
    <div className="s-msg">
      <img src={markUrl} alt="" className="s-logo" />
      <div className="col">
        <div className="who">
          {t('left.assistant')}
          <span className="role">{t('session.secretary')}</span>
        </div>
        <div className="bubble">{text}</div>
      </div>
    </div>
  )
}

export function CopyButton({ text }: { text: string }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <div className="msg-tools" role="group" aria-label={t('msg.tools')}>
      <button className="text-btn h-plain" onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}>
        {copied ? t('msg.copied') : t('msg.copy')}
      </button>
    </div>
  )
}

export function EngineAvatar({ engine }: { engine: EngineId }) {
  const t = useT()
  return (
    <span className="avatar-engine" aria-hidden="true">
      {t(engine === 'codex' ? 'engine.codex.ini' : 'engine.claude_code.ini')}
    </span>
  )
}

function workLine(t: T, run: Run, tools: number, files: number): string | null {
  if (run.status !== 'completed' || run.endedAt === null || (tools === 0 && files === 0)) return null
  const secs = Math.max(1, Math.round((run.endedAt - run.startedAt) / 1000))
  const time = secs >= 60 ? t('time.ms', { m: Math.floor(secs / 60), s: secs % 60 }) : t('time.s', { s: secs })
  return files > 0 ? t('run.workedFiles', { time, n: files }) : t('run.worked', { time })
}

function FileCard({ artifact }: { artifact: Artifact }) {
  const t = useT()
  return (
    <button className="file-card h-white" onClick={() => useStore.getState().set({ sessionTab: 'outputs' })}>
      <FileIcon />
      <span className="texts">
        <span className="name">{artifact.name}</span>
        <span className="sub">{t('session.viewInOutputs')}</span>
      </span>
    </button>
  )
}

export function Timeline({ view, act, variant }: { view: ConversationView; act: Act; variant: Variant }) {
  const t = useT()
  const workspaces = useStore((s) => s.workspaces)
  const runsByReply = new Map(view.runs.map((r) => [r.replyMessageId, r]))
  const latestRun = view.runs.at(-1)
  const queued = view.messages.filter((m): m is Extract<Message, { author: 'user' }> => m.author === 'user' && m.delivery === 'queued')
  const items: React.ReactNode[] = []
  const session = variant === 'session'

  for (const m of view.messages) {
    if (m.author === 'user') {
      if (m.delivery === 'sent')
        items.push(
          <div key={m.id} className={session ? 's-user' : 'msg-u'}>
            {session ? <UserText message={m} /> : <div className="bubble">{m.text}</div>}
          </div>
        )
      continue
    }
    if (m.author === 'note') {
      items.push(
        m.kind === 'joined' ? (
          <div key={m.id} className="sys-line">
            {m.text}
          </div>
        ) : (
          <div key={m.id} className="s-note">
            <RefreshIcon />
            <span>{m.text}</span>
          </div>
        )
      )
      continue
    }
    if (m.author === 'assistant') {
      items.push(session ? <SessionAssistant key={m.id} text={m.text} /> : <AssistantText key={m.id} text={m.text} />)
      const reminder = view.reminders.find((r) => r.messageId === m.id)
      if (reminder) items.push(<ReminderButton key={reminder.id} reminder={reminder} act={act} />)
      if (m.signedOut) items.push(<SignInButton key={m.id + '-signin'} engine={m.signedOut} since={m.createdAt} />)
      continue
    }
    const run = runsByReply.get(m.id)
    const live = run && (run.status === 'running' || run.status === 'stopping')
    const isLatest = run?.id === latestRun?.id
    if (session) {
      const files = run ? view.artifacts.filter((a) => a.runId === run.id) : []
      const work = run ? workLine(t, run, view.tools.filter((x) => x.runId === run.id).length, files.length) : null
      if (m.text || files.length > 0)
        items.push(
          <div key={m.id} className="s-msg">
            <EngineAvatar engine={m.engine} />
            <div className="col">
              <div className="who">{engineName(t, m.engine)}</div>
              {work && (
                <div className="work">
                  <ClockIcon />
                  {work}
                </div>
              )}
              {m.text && <div className="bubble">{m.text}</div>}
              {files.map((f) => (
                <FileCard key={f.id} artifact={f} />
              ))}
              {m.text && isLatest && !live && <CopyButton text={m.text} />}
            </div>
          </div>
        )
    } else {
      if (m.text) items.push(<AssistantText key={m.id} text={m.text} copy={isLatest && !live} />)
      else if (run?.status === 'running') items.push(<AssistantText key={m.id} text={t('main.thinking')} loading />)
    }
    if (!run) continue
    for (const plan of view.plans.filter((p) => p.runId === run.id && p.status !== 'applied'))
      items.push(
        <div key={plan.id} className="msg-act">
          <button className="btn-primary h-primary" disabled={plan.status === 'expired'} onClick={() => useStore.getState().set({ card: { kind: 'plan', planId: plan.id } })}>
            {t(plan.status === 'expired' ? 'plan.expired' : 'plan.open')}
          </button>
        </div>
      )
    const sent = view.sentQuestions.filter((q) => q.runId === run.id)
    const targets = [...new Set(sent.map((q) => q.workItemId))]
    for (const id of targets) {
      const title = workspaces.flatMap((w) => w.items).find((i) => i.id === id)?.title
      if (!title) continue
      items.push(
        <div key={`${run.id}:enter:${id}`} className="msg-act">
          <button className="btn-primary h-primary" onClick={() => void act(() => useStore.getState().openSession(id))}>
            {t('session.enter', { title })}
          </button>
        </div>
      )
    }
    for (const p of view.pendingApprovals.filter((a) => a.runId === run.id))
      items.push(<ApprovalCard key={`${run.id}:${p.request.requestId}`} run={run} request={p.request} act={act} />)
    if (isLatest) {
      const card = runCard(t, run, view, act, variant)
      if (card) items.push(<div key={`${run.id}:card`}>{card}</div>)
    }
  }

  for (const q of queued)
    items.push(
      <div key={q.id} className="msg-q">
        <UserText message={q}>
          <div className="meta">
            <span>{t('msg.queued')}</span>
            <button className="text-btn h-plain" onClick={() => void act(() => call('message.withdraw', { messageId: q.id }))}>
              {t('msg.withdraw')}
            </button>
          </div>
        </UserText>
      </div>
    )
  return <>{items}</>
}

function ReminderButton({ reminder, act }: { reminder: Reminder; act: Act }) {
  const t = useT()
  const ws = useStore((s) => s.workspaces.find((w) => w.workspace.id === reminder.workspaceId))
  const item = ws?.items.find((i) => i.id === reminder.workItemId)
  if (reminder.actedAt !== null || !ws || ws.workspace.status === 'delivered') return null
  const deliver = reminder.kind === 'deliver'
  if (deliver ? ws.items.some((i) => i.status !== 'done') : item?.status !== 'todo') return null
  const go = async () => {
    if (deliver) await call('workspace.deliver', { workspaceId: reminder.workspaceId })
    else await useStore.getState().openSession(item!.id)
    await call('reminder.acted', { reminderId: reminder.id })
  }
  return (
    <div className="msg-act">
      <button className="btn-primary h-primary" onClick={() => void act(go)}>
        {t(deliver ? 'reminder.deliverBtn' : 'reminder.doNow')}
      </button>
    </div>
  )
}

function SignInButton({ engine, since }: { engine: EngineId; since: number }) {
  const t = useT()
  const state = useStore((s) => s.engines?.find((e) => e.engine === engine))
  const loginAt = useStore((s) => s.loginAt[engine] ?? 0)
  const openedAt = useStore((s) => s.openedAt)
  const back = signedBack({ state, loginAt, openedAt }, since)
  const show = !!state && !back
  useRecheck(show, since)
  if (!show) return null
  return (
    <div className="msg-act">
      <button className="btn-primary h-primary" onClick={() => void useStore.getState().openSettings('profile')}>
        {t('run.signIn')}
      </button>
    </div>
  )
}

let lookedAt = 0

function useRecheck(waiting: boolean, since: number) {
  useEffect(() => {
    if (!waiting) return
    const again = () => {
      if (Date.now() - lookedAt < 1000) return
      lookedAt = Date.now()
      void useStore.getState().recheck()
    }
    if (Date.now() - since > 30_000) again()
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [waiting, since])
}

function runCard(t: T, run: Run, view: ConversationView, act: Act, variant: Variant): React.ReactNode {
  const engine = engineName(t, run.engine)
  const conversationId = view.conversation.id
  if (run.status === 'running' || run.status === 'stopping') {
    const stopping = run.status === 'stopping'
    return (
      <div className="card center" role="status">
        <EngineAvatar engine={run.engine} />
        <span className="stack">
          <span className="title">{t(stopping ? 'run.stopping' : 'run.working', { engine })}</span>
          <span className="sub">{t(stopping ? 'run.stoppingSub' : 'run.workingSub')}</span>
        </span>
        <button className="btn-stop h-white" disabled={stopping} onClick={() => void act(() => call('run.stop', { conversationId }))}>
          <span className="sq" aria-hidden="true" />
          {t('run.stop')}
        </button>
      </div>
    )
  }
  if (run.status === 'stopped') {
    return <div className="sys-line">{t('run.stopped', { engine })}</div>
  }
  return stopKind(run) && <StoppedCard run={run} view={view} act={act} variant={variant} />
}

function StoppedCard({ run, view, act, variant }: { run: Run; view: ConversationView; act: Act; variant: Variant }) {
  const t = useT()
  const [busy, setBusy] = useState<'check' | 'go' | null>(null)
  const engine = view.conversation.config.engine
  const state = useStore((s) => s.engines?.find((e) => e.engine === engine))
  const windows = useStore((s) => s.quota[engine])
  const checkedAt = useStore((s) => s.checkedAt)
  const loginAt = useStore((s) => s.loginAt[engine] ?? 0)
  const quotaAt = useStore((s) => s.quotaAt[engine] ?? 0)
  const openedAt = useStore((s) => s.openedAt)
  const lost = signedOutAt(view.runs, engine)
  const card = stopCard(run, engine, { state, windows, checkedAt, loginAt, quotaAt, openedAt }, Date.now(), lost)

  const stale = (run.errorKind === 'not_logged_in' || run.errorKind === 'not_installed') && run.endedAt !== null
  useEffect(() => {
    const s = useStore.getState()
    if (stale && s.engines && s.checkedAt <= run.endedAt!) void s.detect().catch(() => {})
  }, [stale, run.id, run.endedAt])

  useRecheck(card === 'not_logged_in' || card === 'not_installed' || card === 'quota_exhausted', engine === run.engine ? (run.endedAt ?? run.startedAt) : lost)

  if (!card) return null
  const conversationId = view.conversation.id
  const go = () =>
    act(() => (engine === run.engine ? call('run.retry', { runId: run.id }) : call('message.send', { conversationId, text: t('run.continue') })))
  const press = async (action: () => Promise<unknown>, kind: 'check' | 'go') => {
    setBusy(kind)
    try {
      await action()
    } finally {
      setBusy((now) => (now === kind ? null : now))
    }
  }
  const button = (label: string, action: () => Promise<unknown>, kind: 'check' | 'go' = 'go') => (
    <div className="btns">
      <button className="btn-sm-primary h-primary" disabled={busy === kind} onClick={() => void press(action, kind)}>
        {label}
      </button>
    </div>
  )
  if (card === 'connected') {
    return (
      <div className="card" role="status">
        <EngineAvatar engine={engine} />
        <span className="main-col">
          <span className="title-line">
            <span className="title">{t('run.connected')}</span>
          </span>
          <span className="sub">{t('run.connectedSub')}</span>
          {button(t('run.continue'), go)}
        </span>
      </div>
    )
  }
  const shown = card === 'context_too_long' || (!state && card === stopKind(run)) ? run.engine : engine
  const name = engineName(t, shown)
  const part = variant === 'session' && card !== 'context_too_long' ? 'subItem' : 'sub'
  return (
    <div className="card" role="alert">
      <EngineAvatar engine={shown} />
      <span className="main-col">
        <span className="title-line">
          <span className="title">{t(`err.${card}.title`, { engine: name })}</span>
          <span className="chip warn">{t(`err.${card}.chip`)}</span>
        </span>
        <span className="sub">{t(`err.${card}.${part}` as TextKey, { engine: name })}</span>
        {card === 'not_logged_in'
          ? button(t('run.signIn'), async () => useStore.getState().openSettings('profile'))
          : card === 'not_installed'
            ? button(t('onb.redetect'), () => useStore.getState().recheck(), 'check')
            : card === 'quota_exhausted'
              ? button(t('run.continue'), go)
              : card !== 'context_too_long' && button(t('run.retry'), go)}
      </span>
    </div>
  )
}

function ApprovalCard({ run, request, act }: { run: Run; request: ApprovalRequest; act: Act }) {
  const t = useT()
  const [sent, setSent] = useState(false)
  const engine = engineName(t, run.engine)
  const detail = [
    request.summary,
    ...request.paths.map((p) => t('approve.path.line', { value: p })),
    ...(request.command && request.command !== request.summary ? [t('approve.command.line', { value: request.command })] : [])
  ]
    .filter(Boolean)
    .join('\n')
  const answer = (decision: 'approve' | 'deny') => {
    setSent(true)
    void act(() => call('approval.respond', { runId: run.id, requestId: request.requestId, decision })).finally(() => setSent(false))
  }
  return (
    <div className="card" role="group">
      <EngineAvatar engine={run.engine} />
      <span className="main-col">
        <span className="title-line">
          <span className="title">{t(`approve.${request.kind}` as TextKey, { engine })}</span>
          <span className="chip warn">{t('approve.chip')}</span>
        </span>
        <span className="sub">{t('approve.sub', { mode: approvalLabel(t, run.engine, run.approvalMode) })}</span>
        {detail && <div className="detail">{detail}</div>}
        <div className="btns">
          <button className="btn-sm-primary h-primary" disabled={sent} onClick={() => answer('approve')}>
            {t('approve.allow')}
          </button>
          <button className="btn-sm h-white" disabled={sent} onClick={() => answer('deny')}>
            {t('approve.deny')}
          </button>
        </div>
      </span>
    </div>
  )
}
