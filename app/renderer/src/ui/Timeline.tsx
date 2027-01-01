import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { ConversationConfig, ChangedFile, ConversationView, FileRef, Message, Run } from '../../../../contracts/conversation.js'
import type { ApprovalRequest, EngineId } from '../../../../contracts/engine.js'
import type { Artifact, Plan, Reminder, SentQuestion } from '../../../../contracts/workspace.js'
import type { TextKey } from '../i18n/index.js'
import markUrl from '../assets/cord-mark.svg'
import { hasWords, type Stage } from '../../../shared/markdown.js'
import { signedBack, signedOutAt, stopCard, stopKind } from '../lib/agent.js'
import { call } from '../lib/api.js'
import { approvalLabel, approvalNotes } from '../lib/approval.js'
import { share } from '../lib/live.js'
import { engineName, useStore, useT, type T } from '../lib/store.js'
import { refetch, type Act, type Send } from '../lib/talk.js'
import { AgentLogo } from './AgentLogo.js'
import { ChangedFiles, FilesToChange } from './ChangedFiles.js'
import { UserText } from './FileRefs.js'
import { useCopied } from './copy.js'
import { ClockIcon, FileIcon, RefreshIcon } from './icons.js'
import { OnceButton } from './OnceButton.js'
import { Reply } from './Reply.js'
import { Steps } from './Steps.js'

export type Variant = 'main' | 'session'

export function AssistantText({ id, text, loading, reply, copy, children }: { id?: string; text?: string; loading?: boolean; reply?: React.ReactNode; copy?: React.ReactNode; children?: React.ReactNode }) {
  const t = useT()
  return (
    <div className="msg-a">
      <img src={markUrl} alt="" />
      <div className="body">
        <div className="who">{t('left.assistant')}</div>
        {text && (
          <div className={`text ${loading ? 'loading' : ''}`} data-message={id}>
            {text}
          </div>
        )}
        {reply}
        {children}
        {copy}
      </div>
    </div>
  )
}

function SessionAssistant({ id, text }: { id: string; text: string }) {
  const t = useT()
  return (
    <div className="s-msg">
      <img src={markUrl} alt="" className="s-logo" />
      <div className="col">
        <div className="who">
          {t('left.assistant')}
          <span className="role">{t('session.secretary')}</span>
        </div>
        <div className="text" data-message={id}>
          {text}
        </div>
      </div>
    </div>
  )
}

function CopyButton({ text, stage }: { text: string; stage?: Stage }) {
  const t = useT()
  const [copied, copy] = useCopied()
  return (
    <div className="msg-tools" role="group" aria-label={t('msg.tools')}>
      <button className="text-btn h-plain" onClick={() => copy({ reply: text, stage })}>
        {copied ? t('msg.copied') : t('msg.copy')}
      </button>
    </div>
  )
}

const EngineAvatar = ({ engine }: { engine: EngineId }) => <AgentLogo engine={engine} className="face-agent small" />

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

function useByRun<X extends { runId: string | null }>(list: X[]): Map<string | null, X[]> {
  const last = useRef(new Map<string | null, X[]>())
  return useMemo(() => {
    const next = new Map<string | null, X[]>()
    for (const x of list) {
      const own = next.get(x.runId)
      if (own) own.push(x)
      else next.set(x.runId, [x])
    }
    for (const [runId, own] of next) next.set(runId, share(last.current.get(runId), own))
    return (last.current = next)
  }, [list])
}
const NONE: never[] = []

export function Timeline({ view, shown, act, send, variant }: { view: ConversationView;  shown: number; act: Act; send: Send; variant: Variant }) {
  const t = useT()
  const itemId = view.conversation.workItemId
  const folder = useStore((s) => (itemId ? s.workspaces.find((w) => w.items.some((i) => i.id === itemId))?.workspace.folder : s.settings?.defaultFolder) ?? null)
  const runs = useMemo(() => new Map(view.runs.map((r) => [r.replyMessageId, r])), [view.runs])
  const reminders = useMemo(() => new Map(view.reminders.map((r) => [r.messageId, r])), [view.reminders])
  const tools = useByRun(view.tools)
  const files = useByRun(view.artifacts)
  const changed = useByRun(view.changedFiles)
  const plans = useByRun(view.plans)
  const sent = useByRun(view.sentQuestions)
  const approvals = useByRun(view.pendingApprovals)
  const latest = view.runs.at(-1)
  const conversationId = view.conversation.id
  const items: React.ReactNode[] = []
  const queued: UserMessage[] = []

  for (const m of view.messages.slice(-shown)) {
    if (m.author === 'user' && m.delivery === 'queued') {
      queued.push(m)
      continue
    }
    const run = m.author === 'agent' ? runs.get(m.id) : undefined
    const isLatest = !!run && run === latest
    const of = <X,>(groups: Map<string | null, X[]>): X[] => (run && groups.get(run.id)) || NONE
    items.push(
      <MessageRow
        key={m.id}
        message={m}
        run={run}
        isLatest={isLatest}
        reminder={reminders.get(m.id)}
        tools={of(tools).length}
        files={of(files)}
        changed={of(changed)}
        plans={of(plans)}
        sent={of(sent)}
        folder={folder}
        act={act}
        variant={variant}
      />
    )
    if (!run) continue
    if (isLatest && view.steps.length > 0) items.push(<Steps key={`${run.id}:steps`} steps={view.steps} running={going(run)} />)
    for (const p of of(approvals))
      items.push(<ApprovalCard key={`${run.id}:${p.request.requestId}`} run={run} request={p.request} config={view.conversation.config} conversationId={conversationId} folder={folder} act={act} />)
    if (isLatest) {
      const card = runCard(t, run, view, act, send, variant)
      if (card) items.push(<div key={`${run.id}:card`}>{card}</div>)
    }
  }

  for (const q of queued)
    items.push(
      <div key={q.id} className="msg-q">
        <UserText message={q}>
          <div className="meta">
            <span>{t('msg.queued')}</span>
            <OnceButton className="text-btn h-plain" go={() => act(() => call('message.withdraw', { messageId: q.id }))}>
              {t('msg.withdraw')}
            </OnceButton>
          </div>
        </UserText>
      </div>
    )
  return <>{items}</>
}

const going = (run: Run | undefined): boolean => run?.status === 'running' || run?.status === 'stopping'

type UserMessage = Extract<Message, { author: 'user' }>

function UserRow({ message: m, variant }: { message: UserMessage; variant: Variant }) {
  return variant === 'session' ? (
    <div className="s-user">
      <UserText message={m} />
    </div>
  ) : (
    <div className="msg-u">
      <div className="bubble" data-message={m.id}>
        {m.text}
      </div>
    </div>
  )
}

export function SendingRow({ conversationId, text, refs, variant }: { conversationId: string; text: string; refs: FileRef[]; variant: Variant }) {
  return <UserRow message={{ author: 'user', id: 'sending', conversationId, text, refs, files: refs.map((r) => r.path), delivery: 'sent', createdAt: 0 }} variant={variant} />
}

interface RowProps {
  message: Message
  run: Run | undefined
  isLatest: boolean
  reminder: Reminder | undefined
  tools: number
  files: Artifact[]
  changed: ChangedFile[]
  plans: Plan[]
  sent: SentQuestion[]
  folder: string | null
  act: Act
  variant: Variant
}

const MessageRow = memo(function MessageRow({ message: m, run, isLatest, reminder, tools, files, changed, plans, sent, folder, act, variant }: RowProps) {
  const t = useT()
  const session = variant === 'session'
  if (m.author === 'user') return <UserRow message={m} variant={variant} />
  if (m.author === 'note')
    return m.kind === 'joined' ? (
      <div className="sys-line">{m.text}</div>
    ) : (
      <div className="s-note">
        <RefreshIcon />
        <span>{m.text}</span>
      </div>
    )
  if (m.author === 'assistant')
    return (
      <>
        {session ? <SessionAssistant id={m.id} text={m.text} /> : <AssistantText id={m.id} text={m.text} />}
        {reminder && <ReminderButton reminder={reminder} act={act} />}
        {m.signedOut && <SignInButton engine={m.signedOut} since={m.createdAt} />}
      </>
    )

  const live = going(run)
  const stage = live ? 'live' : run && run.status !== 'completed' ? 'cut' : undefined
  const words = hasWords(m.text, stage)
  const copy = words && isLatest && !live && <CopyButton text={m.text} stage={stage} />
  const reply = words && <Reply text={m.text} stage={stage} conversationId={m.conversationId} from={m.id} folder={folder} className="text" />
  const edited = live ? NONE : changed
  const work = session && run ? workLine(t, run, tools, files.length) : null
  const targets = [...new Set(sent.map((q) => q.workItemId))]
  return (
    <>
      {session
        ?
          (words || files.length > 0 || edited.length > 0) && (
            <div className="s-msg">
              <EngineAvatar engine={m.engine} />
              <div className="col">
                <div className="who">{engineName(t, m.engine)}</div>
                {work && (
                  <div className="work">
                    <ClockIcon />
                    {work}
                  </div>
                )}
                {reply}
                <ChangedFiles files={edited} folder={folder} />
                {files.map((f) => (
                  <FileCard key={f.id} artifact={f} />
                ))}
                {copy}
              </div>
            </div>
          )
        : words || edited.length > 0
          ? (
            <AssistantText reply={reply} copy={copy}>
              <ChangedFiles files={edited} folder={folder} />
            </AssistantText>
          )
          : run?.status === 'running' && <AssistantText text={t('main.thinking')} loading />}
      {plans
        .filter((p) => p.status !== 'applied')
        .map((plan) => (
          <div key={plan.id} className="msg-act">
            <button className="btn-primary h-primary" disabled={plan.status === 'expired'} onClick={() => useStore.getState().set({ card: { kind: 'plan', planId: plan.id } })}>
              {t(plan.status === 'expired' ? 'plan.expired' : 'plan.open')}
            </button>
          </div>
        ))}
      {targets.map((id) => (
        <EnterButton key={id} workItemId={id} act={act} />
      ))}
    </>
  )
})

function EnterButton({ workItemId, act }: { workItemId: string; act: Act }) {
  const t = useT()
  const title = useStore((s) => s.workspaces.flatMap((w) => w.items).find((i) => i.id === workItemId)?.title)
  if (!title) return null
  return (
    <div className="msg-act">
      <OnceButton className="btn-primary h-primary" go={() => act(() => useStore.getState().openSession(workItemId))}>
        {t('session.enter', { title })}
      </OnceButton>
    </div>
  )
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
      <OnceButton className="btn-primary h-primary" go={() => act(go)}>
        {t(deliver ? 'reminder.deliverBtn' : 'reminder.doNow')}
      </OnceButton>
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

function runCard(t: T, run: Run, view: ConversationView, act: Act, send: Send, variant: Variant): React.ReactNode {
  const engine = engineName(t, run.engine)
  const conversationId = view.conversation.id
  if (going(run)) {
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
  return stopKind(run) && <StoppedCard run={run} view={view} act={act} send={send} variant={variant} />
}

function StoppedCard({ run, view, act, send, variant }: { run: Run; view: ConversationView; act: Act; send: Send; variant: Variant }) {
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
  const go = () => (engine === run.engine ? act(() => call('run.retry', { runId: run.id })) : send(t('run.continue')))
  const press = async (action: () => Promise<unknown>, kind: 'check' | 'go') => {
    setBusy(kind)
    try {
      if ((await action()) === true) await refetch(conversationId)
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

function ApprovalCard({ run, request, config, conversationId, folder, act }: { run: Run; request: ApprovalRequest; config: ConversationConfig; conversationId: string; folder: string | null; act: Act }) {
  const t = useT()
  const [sent, setSent] = useState(false)
  const engine = engineName(t, run.engine)
  const mode = request.approvalMode ?? run.approvalMode
  const saved = useStore((s) => s.settings?.workDefaults[run.engine].approvalMode ?? null)
  const here = config.engine === run.engine
  const { why, hint } = approvalNotes(run.engine, mode, here ? config.approvalMode : saved, here, request)
  const changes = request.changes ?? []
  const detail = [
    request.summary,
    ...(changes.length > 0 ? [] : request.paths).map((p) => t('approve.path.line', { value: p })),
    ...(request.command && request.command !== request.summary ? [t('approve.command.line', { value: request.command })] : [])
  ]
    .filter(Boolean)
    .join('\n')
  const answer = (decision: 'approve' | 'deny') => {
    setSent(true)
    void act(() => call('approval.respond', { runId: run.id, requestId: request.requestId, decision })).then((ok) => ok || setSent(false))
  }
  return (
    <div className="card" role="group" data-approval>
      <EngineAvatar engine={run.engine} />
      <span className="main-col">
        <span className="title-line">
          <span className="title">{t(`approve.${request.kind}` as TextKey, { engine })}</span>
          <span className="chip warn">{t('approve.chip')}</span>
        </span>
        <span className="sub">{t(why, { mode: approvalLabel(t, run.engine, mode) })}</span>
        {request.kind === 'plan' ? (
          <Reply text={request.summary} conversationId={conversationId} from={request.requestId} folder={folder} className="detail" />
        ) : (
          detail && <div className="detail">{detail}</div>
        )}
        {changes.length > 0 && <FilesToChange changes={changes} folder={folder} />}
        <div className="btns">
          <button className="btn-sm-primary h-primary" disabled={sent} onClick={() => answer('approve')}>
            {t('approve.allow')}
          </button>
          <button className="btn-sm h-white" disabled={sent} onClick={() => answer('deny')}>
            {t('approve.deny')}
          </button>
        </div>
        {hint && <span className="sub">{t(hint)}</span>}
      </span>
    </div>
  )
}
