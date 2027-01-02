import { randomUUID } from 'node:crypto'

export class RunTokens {
  private readonly runs = new Map<string, string>()

  issue(): string {
    return randomUUID()
  }

  use(fixed: string, run: string): void {
    this.runs.set(fixed, run)
  }

  drop(fixed: string): void {
    this.runs.delete(fixed)
  }

  resolve(token: string): string {
    return this.runs.get(token) ?? token
  }
}
