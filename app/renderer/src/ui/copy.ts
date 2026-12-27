import { useEffect, useState } from 'react'
import { parseReply, toHtml, toPlain, type Stage } from '../../../shared/markdown.js'

interface Copied {
  reply: string
  stage?: Stage
}

export function useCopied(): [boolean, (what: string | Copied) => void] {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = (what: string | Copied) =>
    void (typeof what === 'string' ? navigator.clipboard.writeText(what) : navigator.clipboard.write([replyItem(what)])).then(() => setCopied(true))
  return [copied, copy]
}

function replyItem({ reply, stage }: Copied): ClipboardItem {
  const nodes = parseReply(reply, stage)
  const part = (type: string, value: string) => ({ [type]: new Blob([value], { type }) })
  return new ClipboardItem({ ...part('text/plain', toPlain(nodes)), ...part('text/html', toHtml(nodes)) })
}
