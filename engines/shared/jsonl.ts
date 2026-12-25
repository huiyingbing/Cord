import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

export interface JsonlProcess {
  readonly proc: ChildProcessWithoutNullStreams
  write(message: unknown): void
  endInput(): void
  readonly exited: Promise<{ code: number | string | null; stderr: string }>
  readonly pid: number | undefined
}

export function spawnJsonl(
  file: string,
  args: string[],
  options: { cwd: string; env: Record<string, string>; onMessage: (message: unknown) => void }
): JsonlProcess {
  const proc = spawn(file, args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'] })
  let buffer = ''
  let stderr = ''
  let done = false
  proc.stdout.setEncoding('utf8')
  proc.stderr.setEncoding('utf8')
  proc.stdout.on('data', (chunk: string) => {
    buffer += chunk
    let i: number
    while ((i = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, i)
      buffer = buffer.slice(i + 1)
      if (!line.trim()) continue
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      options.onMessage(message)
    }
  })
  proc.stderr.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-4000)
  })
  proc.stdin.on('error', () => {})
  const exited = new Promise<{ code: number | string | null; stderr: string }>((resolve) => {
    proc.on('error', (error) => {
      done = true
      resolve({ code: -1, stderr: String(error) })
    })
    proc.on('close', (code, signal) => {
      done = true
      resolve({ code: code ?? signal, stderr })
    })
  })
  return {
    proc,
    pid: proc.pid,
    exited,
    write(message) {
      if (done || proc.stdin.destroyed || !proc.stdin.writable) return
      proc.stdin.write(JSON.stringify(message) + '\n')
    },
    endInput() {
      if (!proc.stdin.destroyed) proc.stdin.end()
    }
  }
}
