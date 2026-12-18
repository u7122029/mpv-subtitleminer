import { reactive } from 'vue'
import type { JsonObject } from '../types/json'

interface Pending {
  port: number
  promise: Promise<string>
  finish: (data: string | null, reason: string) => void
}

interface MediaRequests {
  loadingMedia: Record<string, number>
  request: (
    key: string,
    port: number,
    payload: JsonObject,
    duration: number,
    animated?: boolean,
  ) => Promise<string>
  receive: (reply: JsonObject, port: number) => void
  cancel: (reason: string, port?: number) => void
}

export function useMediaRequests(
  send: (payload: JsonObject, port: number) => boolean,
): MediaRequests {
  let nextId = 0
  const pending = new Map<number, Pending>()
  const loadingMedia = reactive<Record<string, number>>({})

  function request(
    key: string,
    port: number,
    payload: JsonObject,
    duration: number,
    animated = false,
  ) {
    const existing = pending.get(loadingMedia[key] ?? -1)
    if (existing) return existing.promise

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
        delete loadingMedia[key]
        if (data) resolve(data)
        else reject(new Error(`${label} failed: ${reason}`))
      }
    })
    pending.set(id, { port, promise, finish })
    loadingMedia[key] = id
    try {
      if (!send({ ...payload, request_id: id }, port)) finish(null, 'disconnected')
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

  return { request, receive, cancel, loadingMedia }
}
