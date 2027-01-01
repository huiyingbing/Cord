import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FileRef, Message } from '../../../../contracts/conversation.js'
import { call } from '../lib/api.js'
import { oldRefs, splitRefs } from '../lib/at.js'
import { tildePath, useStore, useT } from '../lib/store.js'

export const RefIcon = ({ size, className }: { size: number; className?: string }) => (
  <svg aria-hidden="true" className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <path d="M14 3v6h6" />
  </svg>
)

interface TipAt {
  path: string
  line: DOMRect
  pane: DOMRect
}

export function useFileTip() {
  const home = useStore((s) => s.home)
  const [at, setAt] = useState<TipAt | null>(null)
  const hide = useCallback(() => setAt(null), [])
  const show = (name: Element, path: string, x: number) => {
    const lines = [...name.getClientRects()].filter((r) => r.width > 0)
    const line = lines.find((r) => x >= r.left && x <= r.right) ?? lines[0]
    const pane = name.closest('.pane')?.getBoundingClientRect()
    if (!line || !pane) return hide()
    if (at?.path !== path || at.line.top !== line.top || at.line.left !== line.left) setAt({ path, line, pane })
  }
  useEffect(() => {
    if (!at) return
    window.addEventListener('scroll', hide, true)
    return () => window.removeEventListener('scroll', hide, true)
  }, [at, hide])
  return { show, hide, tip: at && createPortal(<FileTip {...at} path={tildePath(home, at.path)} />, document.body) }
}

function FileTip({ path, line, pane }: TipAt) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = box.current!
    const { offsetWidth: w, offsetHeight: h } = el
    const above = line.top - h - 12
    el.style.left = `${Math.max(pane.left + 12, Math.min(pane.right - 12 - w, line.left + line.width / 2 - w / 2))}px`
    el.style.top = `${above < pane.top + 4 ? line.bottom + 12 : above}px`
  })
  return (
    <div className="file-tip" role="tooltip" ref={box} style={{ maxWidth: Math.min(360, pane.width - 24) }}>
      {path}
    </div>
  )
}

export const reveal = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })

type UserMessage = Extract<Message, { author: 'user' }>

export function UserText({ message, children }: { message: UserMessage; children?: React.ReactNode }) {
  const t = useT()
  const [failed, setFailed] = useState(false)
  const { show, hide, tip } = useFileTip()
  const { text, files } = message
  const refs = useMemo(() => (message.refs.length > 0 ? message.refs : oldRefs(text, files)), [message.refs, text, files])

  async function open(ref: FileRef) {
    try {
      await call('message.openFile', { conversationId: message.conversationId, messageId: message.id, file: files.indexOf(ref.path) })
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }
  return (
    <>
      <div className="bubble" data-message={message.id}>
        {splitRefs(text, refs).map((part, i) => {
          if (!part.ref) return part.text
          const { ref, name } = part
          const first = [...name].slice(0, 2).join('')
          return (
            <span key={i} role="link" className="file-ref" onClick={() => void open(ref)} onMouseMove={(e) => show(e.currentTarget, ref.path, e.clientX)} onMouseLeave={hide}>
              <span className="first">
                <RefIcon size={13} />
                {first}
              </span>
              {name.slice(first.length)}
            </span>
          )
        })}
      </div>
      {failed && (
        <div className="open-failed" role="alert" ref={reveal}>
          {t('msg.openFailed')}
        </div>
      )}
      {children}
      {tip}
    </>
  )
}
