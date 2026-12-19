import { reactive } from 'vue'
import type { JsonObject } from '../types/json'

interface Pending {
  key: string
  port: number
  promise: Promise<Blob>
  finish: (data: Blob | null, reason: string) => void
  /** A prefetch nobody is waiting on yet: quiet, and cancellable by `abandon`. */
  lowPriority: boolean
}

interface MediaRequests {
  /** Keys of requests someone is waiting on (prefetches aren't shown as loading). */
  loadingMedia: Record<string, number>
  request: (
    key: string,
    port: number,
    payload: JsonObject,
    duration: number,
    animated?: boolean,
    lowPriority?: boolean,
  ) => Promise<Blob>
  receiveBinary: (frame: Blob, port: number) => Promise<void>
  receive: (reply: JsonObject, port: number) => void
  cancel: (reason: string, port?: number) => void
  abandon: (key: string) => void
}

export function useMediaRequests(
  send: (payload: JsonObject, port: number) => boolean,
): MediaRequests {
  let nextId = 0
  const pending = new Map<number, Pending>()
  const byKey = new Map<string, number>()
  const loadingMedia = reactive<Record<string, number>>({})

  function request(
    key: string,
    port: number,
    payload: JsonObject,
    duration: number,
    animated = false,
    lowPriority = false,
  ) {
    const existingId = byKey.get(key) ?? -1
    const existing = pending.get(existingId)
    if (existing) {
      // Someone now needs a prefetch that's already running: keep it, and show it loading.
      if (!lowPriority && existing.lowPriority) {
        existing.lowPriority = false
        loadingMedia[key] = existingId
      }
      return existing.promise
    }

    const id = ++nextId
    const label = payload.request === 'thumbnail' ? 'Screenshot' : 'Audio'
    const seconds = Math.min(
      220,
      (animated ? 120 : 60) + Math.max(0, duration) * (animated ? 10 : 2),
    )
    let finish!: Pending['finish']
    const promise = new Promise<Blob>((resolve, reject) => {
      const timer = setTimeout(() => finish(null, 'request timed out'), seconds * 1000)
      finish = (data, reason) => {
        clearTimeout(timer)
        pending.delete(id)
        if (byKey.get(key) === id) byKey.delete(key)
        if (loadingMedia[key] === id) delete loadingMedia[key]
        if (data?.size) resolve(data)
        else reject(new Error(`${label} failed: ${reason}`))
      }
    })
    pending.set(id, { key, port, promise, finish, lowPriority })
    byKey.set(key, id)
    if (!lowPriority) loadingMedia[key] = id
    try {
      const body = {
        ...payload,
        binary: true,
        request_id: id,
        ...(lowPriority ? { priority: 'low' } : {}),
      }
      if (!send(body, port)) finish(null, 'disconnected')
    } catch (err) {
      finish(null, err instanceof Error ? err.message : 'could not send request')
    }
    return promise
  }

  // Success frames carry a big-endian u64 request ID then the original file.
  // Read just the header. Blob.slice keeps the payload out of the JS heap.
  async function receiveBinary(frame: Blob, port: number) {
    if (frame.size < 8) return
    const header = await frame.slice(0, 8).arrayBuffer()
    const id = Number(new DataView(header).getBigUint64(0))
    if (!Number.isSafeInteger(id)) return
    const entry = pending.get(id)
    if (entry?.port === port) entry.finish(frame.slice(8), 'empty media frame')
  }

  function receive(reply: JsonObject, port: number) {
    if (typeof reply.request_id !== 'number') {
      cancel('update the subtitle server to support media request IDs', port)
      return
    }
    const entry = pending.get(reply.request_id)
    if (entry?.port !== port) return
    // Older servers ignore the binary flag. Decode their JSON reply once.
    if (typeof reply.data === 'string') {
      try {
        const decoded = atob(reply.data)
        const bytes = new Uint8Array(decoded.length)
        for (let i = 0; i < bytes.length; i++) bytes[i] = decoded.charCodeAt(i)
        entry.finish(new Blob([bytes]), 'empty media')
      } catch {
        entry.finish(null, 'invalid base64 media')
      }
    } else entry.finish(null, typeof reply.error === 'string' ? reply.error : 'no data returned')
  }

  function cancel(reason: string, port?: number) {
    for (const entry of pending.values()) {
      if (port === undefined || entry.port === port) entry.finish(null, reason)
    }
  }

  /** Drops a prefetch that's no longer wanted, and tells the server to stop encoding it. */
  function abandon(key: string) {
    const id = byKey.get(key)
    const entry = id === undefined ? undefined : pending.get(id)
    if (!entry?.lowPriority) return
    entry.finish(null, 'no longer needed')
    try {
      send({ request: 'cancel', cancel_id: id! }, entry.port)
    } catch {
      // Disconnected: the server drops the work itself.
    }
  }

  return { request, receive, receiveBinary, cancel, abandon, loadingMedia }
}
