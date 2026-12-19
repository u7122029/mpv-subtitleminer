// The page's cache of encoded screenshots and audio clips, kept to a size budget.
//
// Evict the least recently used blobs first. Keep the newest entry even
// if a single large animation exceeds the budget.
export class MediaCache<T extends { data: Blob }> {
  private entries = new Map<string, T>()
  private bytes = 0
  private readonly maxBytes: number
  private readonly onRemove?: (key: string, value: T) => void

  /** `onRemove` is called for each entry removed, whether evicted, deleted or cleared. */
  constructor(maxBytes: number, onRemove?: (key: string, value: T) => void) {
    this.maxBytes = maxBytes
    this.onRemove = onRemove
  }

  get size(): number {
    return this.entries.size
  }

  get totalBytes(): number {
    return this.bytes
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
    this.bytes += value.data.size
    for (const [oldest] of this.entries) {
      if (this.bytes <= this.maxBytes || oldest === key) break
      this.delete(oldest)
    }
  }

  delete(key: string): void {
    const value = this.entries.get(key)
    if (value === undefined) return
    this.entries.delete(key)
    this.bytes -= value.data.size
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
