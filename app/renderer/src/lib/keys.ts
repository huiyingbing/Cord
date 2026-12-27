export const KEYS = { search: '⌘K', assistant: '⌘1', new: '⌘N', settings: '⌘,' } as const

export function pressed(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): keyof typeof KEYS | undefined {
  if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return undefined
  return (Object.keys(KEYS) as (keyof typeof KEYS)[]).find((name) => KEYS[name] === '⌘' + e.key.toUpperCase())
}
