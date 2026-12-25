import { useEffect, type RefObject } from 'react'

export const isEscape = (e: KeyboardEvent): boolean => e.key === 'Escape' && !e.isComposing && e.keyCode !== 229

export const onBackdrop = (e: React.MouseEvent): boolean => e.target === e.currentTarget && e.detail < 2

export function useDismiss(box: RefObject<HTMLElement | null>, open: boolean, close: () => void): void {
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
}

export function usePopover(anchor: RefObject<HTMLElement | null>, box: RefObject<HTMLElement | null>, onClose: () => void): void {
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element
      if (box.current?.contains(target) || anchor.current?.contains(target)) return
      if (target.classList.contains('overlay')) e.stopPropagation()
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
      anchor.current?.focus()
    }
    const onMove = (e: Event) => {
      if ((e.target as Node).contains(anchor.current)) onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', onMove, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', onMove, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose, anchor, box])
}
