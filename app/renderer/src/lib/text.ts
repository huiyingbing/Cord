export const tidied = (now: string, before?: string): string => (now === before ? now : now.trim())

export function keepAdded(text: string, saved: string, now: string): string {
  if (now === saved || !now.startsWith(saved)) return text
  return [text.trimEnd(), now.slice(saved.length).trim()].filter(Boolean).join('\n')
}
