// The page's cache of encoded screenshots and audio clips, kept to a size budget.
//
// Entries are base64 text, which can add up quickly (an animated screenshot can be several
// megabytes), so the least recently used ones are dropped once the cache holds more than
// `maxChars` characters. The newest entry is always kept, however large.

export class MediaCache<T extends { data: string }> {
  private entries = new Map<string, T>()
  private chars = 0
  private readonly maxChars: number
  private readonly onRemove?: (key: string, value: T) => void

  /** `onRemove` is called for each entry removed, whether evicted, deleted or cleared. */
  constructor(maxChars: number, onRemove?: (key: string, value: T) => void) {
    this.maxChars = maxChars
    this.onRemove = onRemove
  }

  get size(): number {
    return this.entries.size
  }

  get totalChars(): number {
    return this.chars
  }

  /** The entry for `key`, marking it most recently used. */
  get(key: string): T | undefined {
    const value = this.entries.get(key)
    if (value !== undefined) {
      this.entries.delete(key)
      this.entries.set(key, value)
    }
    return value
  }

  set(key: string, value: T): void {
    this.delete(key)
    this.entries.set(key, value)
    this.chars += value.data.length
    for (const [oldest] of this.entries) {
      if (this.chars <= this.maxChars || oldest === key) break
      this.delete(oldest)
    }
  }

  delete(key: string): void {
    const value = this.entries.get(key)
    if (value === undefined) return
    this.entries.delete(key)
    this.chars -= value.data.length
    this.onRemove?.(key, value)
  }

  /** Removes every entry whose key matches. */
  deleteWhere(match: (key: string) => boolean): void {
    for (const key of [...this.entries.keys()]) if (match(key)) this.delete(key)
  }

  clear(): void {
    this.deleteWhere(() => true)
  }
}
