import { closeSync, fstatSync, openSync, readSync } from 'node:fs'

export const MAX_OUTPUT = 20_000

const CONTROL = /\x1b\[[0-9;:?<=>]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -/]*[0-~]/g

export function plainOutput(raw: string): string {
  const text = raw
    .replace(CONTROL, '')
    .split('\n')
    .map((line) => {
      const own = line.replace(/\r+$/, '')
      return own.slice(own.lastIndexOf('\r') + 1).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    })
    .join('\n')
    .trimEnd()
  if (text.length <= MAX_OUTPUT) return text
  const tail = text.slice(-MAX_OUTPUT)
  const start = tail.indexOf('\n') + 1
  return start < MAX_OUTPUT / 2 ? tail.slice(start) : tail
}

export function readTail(path: string, bytes = MAX_OUTPUT * 4): string | null {
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch {
    return null
  }
  try {
    const { size } = fstatSync(fd)
    const buffer = Buffer.alloc(Math.min(size, bytes))
    const read = readSync(fd, buffer, 0, buffer.length, size - buffer.length)
    const text = buffer.toString('utf8', 0, read)
    return size > bytes ? text.replace(/^\ufffd+/, '') : text
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}
