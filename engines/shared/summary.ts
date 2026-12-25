export function toolSummary(name: string, input: Record<string, unknown>): string {
  for (const key of ['command', 'file_path', 'path', 'query', 'url', 'pattern', 'notebook_path']) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return `${name} ${value}`.slice(0, 200)
  }
  return name
}
