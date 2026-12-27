export class AsyncQueue<T> implements AsyncIterable<T> {
  private items: T[] = []
  private ended = false
  private wake: (() => void) | null = null
  private settle!: () => void
  readonly whenEnded = new Promise<void>((resolve) => (this.settle = resolve))

  push(item: T): void {
    if (this.ended) return
    this.items.push(item)
    this.wake?.()
  }

  end(): void {
    this.ended = true
    this.wake?.()
    this.settle()
  }

  get isEnded(): boolean {
    return this.ended
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: async () => {
        while (this.items.length === 0 && !this.ended) {
          await new Promise<void>((r) => (this.wake = r))
          this.wake = null
        }
        const item = this.items.shift()
        return item === undefined ? { value: undefined, done: true } : { value: item, done: false }
      }
    }
  }
}
