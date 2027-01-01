import { memo, useMemo, useRef, useState } from 'react'
import { linkedPath, linkTarget, parseReply, webUrl, type Link, type PhrasingContent, type RootContent, type Stage } from '../../../shared/markdown.js'
import { call } from '../lib/api.js'
import { share } from '../lib/live.js'
import { useT } from '../lib/store.js'
import { useCopied } from './copy.js'
import { RefIcon, reveal, useFileTip } from './FileRefs.js'
import { CheckIcon, CircleIcon } from './icons.js'

interface LinkActs {
  open(url: string): void
  show(name: Element, url: string, x: number): void
  hide(): void
}

interface Props {
  text: string
  stage?: Stage
  conversationId: string
  from: string
  folder: string | null
  className: string
}

export const Reply = memo(function Reply({ text, stage, conversationId, from, folder, className }: Props) {
  const t = useT()
  const [failed, setFailed] = useState<'web' | 'file' | null>(null)
  const { show, hide, tip } = useFileTip()
  const tipRef = useRef(show)
  tipRef.current = show
  const last = useRef<RootContent[]>([])
  const nodes = useMemo(() => (last.current = share(last.current, parseReply(text, stage))), [text, stage])
  const acts = useMemo<LinkActs>(() => ({
    open: (url) =>
      void call('message.openLink', { conversationId, from, url }).then(
        () => setFailed(null),
        () => setFailed(linkTarget(url))
      ),
    show: (name, url, x) => tipRef.current(name, fullPlace(url, folder), x),
    hide
  }), [conversationId, from, folder, hide])
  return (
    <>
      <div className={`${className} md`} data-message={from}>
        <Blocks nodes={nodes} acts={acts} />
      </div>
      {failed && (
        <div className="open-failed left" role="alert" ref={reveal}>
          {t(failed === 'web' ? 'msg.linkFailed' : 'msg.openFailed')}
        </div>
      )}
      {tip}
    </>
  )
})

function fullPlace(url: string, folder: string | null): string {
  if (linkTarget(url) === 'web') return webUrl(url)
  const path = linkedPath(url)
  return /^[/~]/.test(path) || !folder ? path : `${folder}/${path.replace(/^(?:\.\/)+/, '')}`
}

function Blocks({ nodes, acts }: { nodes: RootContent[]; acts: LinkActs }) {
  return nodes.map((n, i) => <Block key={i} node={n} acts={acts} />)
}

const Block = memo(function Block({ node: n, acts }: { node: RootContent; acts: LinkActs }) {
  switch (n.type) {
    case 'paragraph':
      return (
        <div className="p">
          <Inline nodes={n.children} acts={acts} />
        </div>
      )
    case 'heading':
      return (
        <div className="h" role="heading" aria-level={n.depth}>
          <Inline nodes={n.children} acts={acts} />
        </div>
      )
    case 'list': {
      const digits = n.ordered ? String(Math.max(...n.children.map((item, i) => item.data?.number ?? i + 1))).length : 1
      return (
        <div className="md-list" role="list" style={digits > 1 ? ({ '--mark': `${digits * 8 + 13}px` } as React.CSSProperties) : undefined}>
          {n.children.map((item, i) => {
            const mark = <Mark checked={item.checked} number={n.ordered ? (item.data?.number ?? i + 1) : null} />
            const [head, ...rest] = item.children
            return (
              <div key={i} role="listitem">
                <div className="p">
                  {mark}
                  {head?.type === 'paragraph' && <Inline nodes={head.children} acts={acts} />}
                </div>
                <Blocks nodes={head?.type === 'paragraph' ? rest : item.children} acts={acts} />
              </div>
            )
          })}
        </div>
      )
    }
    case 'blockquote':
      return (
        <div className="md-quote">
          <Blocks nodes={n.children} acts={acts} />
        </div>
      )
    case 'thematicBreak':
      return <div className="md-hr" role="separator" />
    case 'code':
      return <CodeBox lang={n.lang ?? ''} text={n.value} />
    case 'table': {
      const [head, ...rows] = n.children
      const columns = head?.children ?? []
      const align = (i: number) => (n.align?.[i] ? { textAlign: n.align[i] } : undefined)
      return (
        <div className="md-table">
          <table>
            <thead>
              <tr>
                {columns.map((c, i) => (
                  <th key={i} style={align(i)}>
                    <Inline nodes={c.children} acts={acts} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {columns.map((_, i) => (
                    <td key={i} style={align(i)}>
                      <Inline nodes={row.children[i]?.children ?? []} acts={acts} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    default:
      return null
  }
})

function Mark({ checked, number }: { checked?: boolean | null | undefined; number: number | null }) {
  const t = useT()
  if (typeof checked === 'boolean')
    return (
      <span className="mark icon">
        {checked ? <CheckIcon label={t('steps.done')} /> : <CircleIcon label={t('steps.wait')} />}
        <span aria-hidden="true">{checked ? '✓ ' : '○ '}</span>
      </span>
    )
  if (number !== null) return <span className="mark">{number}. </span>
  return (
    <span className="mark icon" aria-hidden="true">
      <span className="dot" />
      {'• '}
    </span>
  )
}

function Inline({ nodes, acts }: { nodes: PhrasingContent[]; acts: LinkActs }): React.ReactNode {
  return nodes.map((n, i) => {
    if (n.type === 'text') return n.value
    if (n.type === 'break') return '\n'
    if (n.type === 'inlineCode') return <code key={i}>{n.value}</code>
    if (n.type === 'link') return <LinkText key={i} link={n} acts={acts} />
    if (!('children' in n)) return null
    const inner = <Inline nodes={n.children} acts={acts} />
    return n.type === 'delete' ? <s key={i}>{inner}</s> : <strong key={i}>{inner}</strong>
  })
}

function LinkText({ link, acts }: { link: Link; acts: LinkActs }) {
  const { url, children } = link
  const pressed = useRef({ x: 0, y: 0 })
  const target = linkTarget(url)
  const label = <Inline nodes={children} acts={acts} />
  if (!target) return label
  const click = (e: React.MouseEvent) => {
    if (e.detail < 2 && Math.hypot(e.clientX - pressed.current.x, e.clientY - pressed.current.y) < 4) acts.open(url)
  }
  const events = { role: 'link', onMouseDown: (e: React.MouseEvent) => void (pressed.current = { x: e.clientX, y: e.clientY }), onClick: click, onMouseMove: (e: React.MouseEvent) => acts.show(e.currentTarget, url, e.clientX), onMouseLeave: acts.hide }
  if (target === 'web')
    return (
      <span className="md-link web" {...events}>
        {label}
      </span>
    )
  const [head, ...rest] = children
  const name = head?.type === 'text' ? [...head.value] : []
  return (
    <span className="md-link file-ref" {...events}>
      <span className="first">
        <RefIcon size={13} />
        {name.slice(0, 2).join('')}
      </span>
      {name.length > 0 ? name.slice(2).join('') : null}
      <Inline nodes={name.length > 0 ? rest : children} acts={acts} />
    </span>
  )
}

const CodeBox = memo(function CodeBox({ lang, text }: { lang: string; text: string }) {
  const t = useT()
  const [copied, copy] = useCopied()
  return (
    <div className="md-code">
      <div className="head">
        <span>{lang}</span>
        <button className="h-plain" onClick={() => copy(text)}>
          {copied ? t('msg.copied') : t('msg.copy')}
        </button>
      </div>
      <pre>{text}</pre>
    </div>
  )
})
