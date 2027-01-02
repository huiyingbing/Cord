import type { EngineAdapter, EngineId, QuotaWindow, RunningCommand } from '../contracts/engine.js'

export interface EngineStatus {
  engine: EngineId
  installed: boolean
  version: string | null
  loggedIn: boolean
  plan: string | null
}

export interface LoginSession {
  readonly done: Promise<{ ok: boolean }>
  cancel(): Promise<void>
}

export interface EngineDriver extends EngineAdapter {
  status(): Promise<EngineStatus>
  login(openUrl: (url: string) => void): Promise<LoginSession>
  readQuota(): Promise<QuotaWindow[] | null>
  invalidate(): void
  commands(): RunningCommand[]
  onCommands(listener: () => void): void
  commandOutput(id: string): string | null
  stopCommand(id: string): Promise<void>
  release(conversationId: string): Promise<void>
  dispose(): Promise<void>
}
