import { reactive } from 'vue'
import type { JsonObject } from '../types/json'

interface Pending {
  key: string
  port: number
  promise: Promise<string>
  finish: (data: string | null, reason: string) => void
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
  ) => Promise<string>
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
    const promise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => finish(null, 'request timed out'), seconds * 1000)
      finish = (data, reason) => {
        clearTimeout(timer)
        pending.delete(id)
        if (byKey.get(key) === id) byKey.delete(key)
        if (loadingMedia[key] === id) delete loadingMedia[key]
        if (data) resolve(data)
        else reject(new Error(`${label} failed: ${reason}`))
      }
    })
    pending.set(id, { key, port, promise, finish, lowPriority })
    byKey.set(key, id)
    if (!lowPriority) loadingMedia[key] = id
    try {
      const body = { ...payload, request_id: id, ...(lowPriority ? { priority: 'low' } : {}) }
      if (!send(body, port)) finish(null, 'disconnected')
    } catch (err) {
      finish(null, err instanceof Error ? err.message : 'could not send request')
    }
    return promise
  }

  function receive(reply: JsonObject, port: number) {
    if (typeof reply.request_id !== 'number') {
      cancel('update the subtitle server to support media request IDs', port)
      return
    }
    const entry = pending.get(reply.request_id)
    if (entry?.port !== port) return
    entry.finish(
      typeof reply.data === 'string' ? reply.data : null,
      typeof reply.error === 'string' ? reply.error : 'no data returned',
    )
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

  return { request, receive, cancel, abandon, loadingMedia }
}
