// State of each connected player, keyed by port: its server session, media, tracks,
// subtitle history, selection and playback position.
import { reactive } from 'vue'
import type { LoadedTrack, ServerInfo } from '../types/server'
import type { SubtitleMessage } from '../types/subtitles'
import { emptySelection, pruneSelection } from '../utils/selection.ts'

/** Lines kept per player. The server replays at most this many after a gap. */
export const HISTORY_LIMIT = 200

export interface Playback {
  time: number
  paused: boolean
  speed: number
  /** `performance.now()` when the position was reported. */
  at: number
}

function newSession() {
  return reactive({
    session: '',
    path: null as string | null,
    info: null as ServerInfo | null,
    primary: null as LoadedTrack | null,
    secondary: null as LoadedTrack | null,
    tracksKnown: false,
    paused: null as boolean | null,
    messages: [] as SubtitleMessage[],
    // Newest subtitle id received in this server session, including rows since cleared
    // or dropped from the window. A reconnect asks only for lines after it.
    lastId: 0,
    selection: emptySelection(),
  })
}
export type PlayerSession = ReturnType<typeof newSession>

export interface SessionHooks {
  /** Stop media requests for the port. */
  cancelRequests: (port: number, reason: string) => void
  /** Drop cached media for the port's lines. */
  forgetMedia: (port: number) => void
  /** A line left the timeline. */
  lineRemoved: (line: SubtitleMessage) => void
  /** The port's lines were cleared. */
  cleared: (port: number) => void
}

export interface PlayerSessions {
  sessionFor: (port: number) => PlayerSession
  all: () => Iterable<PlayerSession>
  positionOf: (port: number | undefined) => Playback | undefined
  setPosition: (port: number, playback: Omit<Playback, 'at'> | null) => void
  identify: (port: number, sessionId: string) => boolean
  changeMedia: (port: number, path: string | null) => void
  append: (port: number, line: SubtitleMessage) => void
  appendHistory: (port: number, lines: SubtitleMessage[]) => SubtitleMessage | null
  clear: (port: number, resetPlayback?: boolean) => void
  disconnected: (port: number) => void
}

export function usePlayerSessions(hooks: SessionHooks): PlayerSessions {
  const sessions = new Map<number, PlayerSession>()
  // Plain, not reactive: the playhead polls positions every frame, and a reactive value
  // would re-render the whole timeline on each report.
  const positions = new Map<number, Playback>()

  function sessionFor(port: number): PlayerSession {
    let session = sessions.get(port)
    if (!session) {
      session = newSession()
      sessions.set(port, session)
    }
    return session
  }

  function clear(port: number, resetPlayback = true) {
    const session = sessionFor(port)
    hooks.cancelRequests(port, 'subtitles cleared')
    hooks.forgetMedia(port)
    session.messages = []
    session.selection.primary.clear()
    session.selection.secondary.clear()
    if (resetPlayback) {
      positions.delete(port)
      session.paused = null
    }
    hooks.cleared(port)
  }

  /**
   * Records the server session reported on connect. A reconnect to the same session keeps
   * the lines; a new server on the same port starts over. Returns whether it was new.
   */
  function identify(port: number, sessionId: string): boolean {
    const session = sessionFor(port)
    if (sessionId && sessionId === session.session) return false
    clear(port)
    session.session = sessionId
    session.lastId = 0
    session.path = null
    session.primary = session.secondary = null
    session.tracksKnown = false
    return true
  }

  /** A different file starts over; the same path (a reconnect) keeps the lines. */
  function changeMedia(port: number, path: string | null) {
    const session = sessionFor(port)
    if (path === session.path) return
    clear(port)
    session.path = path
  }

  /** Adds a line, dropping the oldest past the window and its selection and media. */
  function append(port: number, line: SubtitleMessage) {
    const session = sessionFor(port)
    session.lastId = Math.max(session.lastId, line.id)
    session.messages.push(line)
    if (session.messages.length > HISTORY_LIMIT) {
      const removed = session.messages.shift()!
      pruneSelection(session.selection, [removed.uid])
      hooks.lineRemoved(removed)
    }
  }

  /** Lines in a history reply that this page hasn't seen. Returns the newest added. */
  function appendHistory(port: number, lines: SubtitleMessage[]): SubtitleMessage | null {
    let newest: SubtitleMessage | null = null
    for (const line of lines) {
      if (line.id > sessionFor(port).lastId) {
        append(port, line)
        newest = line
      }
    }
    return newest
  }

  function setPosition(port: number, playback: Omit<Playback, 'at'> | null) {
    if (playback) positions.set(port, { ...playback, at: performance.now() })
    else positions.delete(port)
  }

  function disconnected(port: number) {
    hooks.cancelRequests(port, 'disconnected')
    positions.delete(port)
    const session = sessionFor(port)
    session.paused = null
    session.info = null
    session.tracksKnown = false
  }

  return {
    sessionFor,
    all: () => sessions.values(),
    positionOf: (port: number | undefined) => positions.get(port ?? 0),
    setPosition,
    identify,
    changeMedia,
    append,
    appendHistory,
    clear,
    disconnected,
  }
}
