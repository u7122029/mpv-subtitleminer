// Media requests to the servers: one pending request per key, however many consumers want
// it, matched to its reply by request id.
import { reactive } from 'vue'
import type { JsonObject } from '../types/json'

/**
 * Who is waiting: `low` is a prefetch nobody needs yet (quiet, and cancellable by
 * `abandon`), `normal` a preview someone is looking at, `high` a card being sent. The
 * server runs higher priorities first.
 */
export type MediaPriority = 'low' | 'normal' | 'high'
const RANK: Record<MediaPriority, number> = { low: 0, normal: 1, high: 2 }

interface Pending {
  key: string
  port: number
  promise: Promise<Blob>
  finish: (data: Blob | null, reason: string) => void
  /** The highest priority of its consumers. Never drops. */
  priority: MediaPriority
  /** Prefetches still wanting it; while only prefetches do, the last to abandon cancels. */
  prefetches: number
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
    priority?: MediaPriority,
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
    priority: MediaPriority = 'normal',
  ) {
    const existingId = byKey.get(key) ?? -1
    const existing = pending.get(existingId)
    if (existing) {
      if (priority === 'low') existing.prefetches++
      if (RANK[priority] > RANK[existing.priority]) {
        // Someone now needs what was only a prefetch, or a send needs a preview: keep the
        // job, show it loading, and let the server run it sooner.
        existing.priority = priority
        loadingMedia[key] = existingId
        try {
          send({ request: 'prioritize', prioritize_id: existingId, priority }, existing.port)
        } catch {
          // Disconnected: the request fails with the connection.
        }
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
    pending.set(id, {
      key,
      port,
      promise,
      finish,
      priority,
      prefetches: priority === 'low' ? 1 : 0,
    })
    byKey.set(key, id)
    if (priority !== 'low') loadingMedia[key] = id
    try {
      const body = {
        ...payload,
        binary: true,
        request_id: id,
        ...(priority === 'normal' ? {} : { priority }),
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

  /**
   * A prefetch no longer wants `key`. When no one else does either, the request fails and
   * the server stops encoding it; a preview or send sharing it is never interrupted.
   */
  function abandon(key: string) {
    const id = byKey.get(key)
    const entry = id === undefined ? undefined : pending.get(id)
    if (!entry || entry.prefetches === 0) return
    entry.prefetches--
    if (entry.priority !== 'low' || entry.prefetches > 0) return
    entry.finish(null, 'no longer needed')
    try {
      send({ request: 'cancel', cancel_id: id! }, entry.port)
    } catch {
      // Disconnected: the server drops the work itself.
    }
  }

  return { request, receive, receiveBinary, cancel, abandon, loadingMedia }
}
