export function keepAdded(text: string, base: string | undefined, current: string): string {
  if (base === undefined || current === base || !current.startsWith(base)) return text
  return [text.trimEnd(), current.slice(base.length).trim()].filter(Boolean).join('\n')
}
