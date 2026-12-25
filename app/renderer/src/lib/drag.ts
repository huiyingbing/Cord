import type { DragEvent } from 'react'
import type { MovePlace } from '../../../../contracts/workspace.js'

export function placeAt(e: DragEvent<HTMLElement>): MovePlace {
  const box = e.currentTarget.getBoundingClientRect()
  return e.clientY > box.top + box.height / 2 ? 'after' : 'before'
}

const none = new Image()
none.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='

let stop: (() => void) | null = null

export function startDrag(e: DragEvent<HTMLElement>, end: () => void, name?: { text: string; dot?: string }): void {
  stop?.()
  const from = e.currentTarget
  const box = from.getBoundingClientRect()
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('application/x-cord', '')
  e.dataTransfer.setDragImage(none, 0, 0)

  const card = name ? document.createElement('div') : (from.cloneNode(true) as HTMLElement)
  if (name) {
    if (name.dot) {
      const dot = document.createElement('span')
      dot.className = 'dot'
      dot.style.background = name.dot
      card.append(dot)
    }
    card.append(name.text)
  } else {
    card.style.width = `${box.width}px`
  }
  card.classList.add(name ? 'drag-name' : 'drag-card')
  card.setAttribute('aria-hidden', 'true')
  const dx = name ? 12 : box.left - e.clientX
  const dy = name ? 14 : box.top - e.clientY
  const follow = (x: number, y: number) => {
    card.style.transform = `translate(${x + dx}px, ${y + dy}px)`
  }
  follow(e.clientX, e.clientY)
  ;(name ? document.body : (from.closest('.board') ?? document.body)).append(card)
  document.documentElement.dataset.dragging = ''

  const over = (ev: globalThis.DragEvent) => {
    ev.preventDefault()
    follow(ev.clientX, ev.clientY)
  }
  const allow = (ev: globalThis.DragEvent) => ev.preventDefault()
  stop = () => {
    stop = null
    card.remove()
    delete document.documentElement.dataset.dragging
    document.removeEventListener('dragover', over, true)
    document.removeEventListener('dragenter', allow, true)
    document.removeEventListener('drop', allow, true)
    document.removeEventListener('dragend', done, true)
    document.removeEventListener('pointermove', moved, true)
    end()
  }
  const done = () => stop?.()
  const moved = (ev: PointerEvent) => {
    if (ev.buttons === 0) done()
  }
  document.addEventListener('dragover', over, true)
  document.addEventListener('dragenter', allow, true)
  document.addEventListener('drop', allow, true)
  document.addEventListener('dragend', done, true)
  document.addEventListener('pointermove', moved, true)
}
