// Requests for a player's whole subtitle track, matched to their replies by request id.
import { isJsonObject, type JsonObject } from '../types/json.ts'
import type { SubtitleMessage } from '../types/subtitles'
import { asString, parseSubtitleMessage } from '../utils/serverMessages.ts'

export interface Transcript {
  lines: SubtitleMessage[]
  /** Why the translation track is missing, if it couldn't be read. */
  warning: string | null
}

interface Pending {
  port: number
  session: string
  resolve: (transcript: Transcript) => void
  reject: (reason: Error) => void
}

// Media requests count up from 1; both kinds of failure arrive as `media_error`.
const FIRST_ID = 2 ** 40
// Longer than the server's own limits: 30 s waiting for a slot, then 180 s in ffmpeg.
const DEADLINE_MS = 220_000

export interface Transcripts {
  request: (port: number, session: string, signal: AbortSignal) => Promise<Transcript>
  /** Handles a reply. False if it isn't for a transcript request. */
  receive: (reply: JsonObject, port: number) => boolean
  cancel: (port: number, reason: string) => void
}

export function useTranscripts(send: (payload: JsonObject, port: number) => boolean): Transcripts {
  let nextId = FIRST_ID
  const pending = new Map<number, Pending>()

  function request(port: number, session: string, signal: AbortSignal) {
    const id = nextId++
    const work = new Promise<Transcript>((resolve, reject) => {
      pending.set(id, { port, session, resolve, reject })
      if (!send({ request: 'transcript', session_id: session, request_id: id }, port))
        reject(new Error('Not connected to mpv.'))
    })
    const timer = setTimeout(
      () => pending.get(id)?.reject(new Error('Reading the subtitle track took too long.')),
      DEADLINE_MS,
    )
    const abort = () => {
      pending.get(id)?.reject(new Error('Cancelled'))
      send({ request: 'cancel', cancel_id: id }, port)
    }
    signal.addEventListener('abort', abort, { once: true })
    return work.finally(() => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      pending.delete(id)
    })
  }

  function receive(reply: JsonObject, port: number) {
    const id = typeof reply.request_id === 'number' ? reply.request_id : -1
    if (id < FIRST_ID) return false
    const entry = pending.get(id)
    if (entry?.port !== port) return true
    if (reply.type !== 'transcript') {
      const reason = asString(reply.error) ?? 'unknown error'
      entry.reject(
        new Error(
          // A server from before this request existed.
          reason === 'invalid request'
            ? 'Update mpv-subtitleminer and restart mpv to mine whole episodes.'
            : `Couldn't read the subtitles: ${reason}.`,
        ),
      )
      return true
    }
    const rows = Array.isArray(reply.rows) ? reply.rows : []
    entry.resolve({
      lines: rows
        .filter(isJsonObject)
        .map((row) => parseSubtitleMessage(row, port, entry.session))
        .filter((line) => line !== null),
      warning: asString(reply.warning),
    })
    return true
  }

  function cancel(port: number, reason: string) {
    for (const entry of pending.values()) if (entry.port === port) entry.reject(new Error(reason))
  }

  return { request, receive, cancel }
}
