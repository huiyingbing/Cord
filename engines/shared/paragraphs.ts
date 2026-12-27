export class Paragraphs {
  private tail = ''
  private fresh = false

  next(): void {
    this.fresh = true
  }

  add(text: string): string {
    const lead = this.fresh && this.tail ? '\n'.repeat(Math.max(0, 2 - (/\n*$/.exec(this.tail)?.[0].length ?? 0))) : ''
    this.fresh = false
    this.tail = (this.tail + lead + text).slice(-2)
    return lead + text
  }
}
