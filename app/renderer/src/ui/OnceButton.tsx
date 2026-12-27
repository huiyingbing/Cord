import { useRef, type ButtonHTMLAttributes } from 'react'

export function OnceButton({ go, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & { go(): Promise<unknown> }) {
  const busy = useRef(false)
  const press = () => {
    if (busy.current) return
    busy.current = true
    void go().finally(() => {
      busy.current = false
    })
  }
  return <button {...rest} onClick={press} />
}
