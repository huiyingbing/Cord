import { execFile } from 'node:child_process'
import type { JsonlProcess } from './jsonl.js'

export function runText(file: string, args: string[], env: Record<string, string>, timeoutMs = 15000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, args, { env, timeout: timeoutMs, killSignal: 'SIGKILL', encoding: 'utf8' }, (error, stdout) => resolve(error ? null : stdout))
  })
}

export async function within(done: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)))
  return Promise.race([done.then(() => true), late]).finally(() => clearTimeout(timer))
}

export async function terminate(p: JsonlProcess, graceMs = 3000): Promise<void> {
  if (await within(p.exited, graceMs)) return
  p.proc.kill('SIGTERM')
  if (await within(p.exited, 3000)) return
  p.proc.kill('SIGKILL')
  await p.exited
}
