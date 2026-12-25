import { execFile } from 'node:child_process'
import type { JsonlProcess } from './jsonl.js'

export function runText(file: string, args: string[], env: Record<string, string>, timeoutMs = 15000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, args, { env, timeout: timeoutMs, encoding: 'utf8' }, (error, stdout) => resolve(error ? null : stdout))
  })
}

export async function terminate(p: JsonlProcess, graceMs = 3000): Promise<void> {
  const wait = (ms: number) => Promise.race([p.exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))])
  if (await wait(graceMs)) return
  p.proc.kill('SIGTERM')
  if (await wait(3000)) return
  p.proc.kill('SIGKILL')
  await p.exited
}
