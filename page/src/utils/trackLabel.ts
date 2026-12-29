import type { LoadedTrack } from '../types/server.ts'

const SIGNS = /sign|song/i

/** A subtitle track's name in a menu, saying so if it will have few or no lines. */
export function trackOptionLabel(track: LoadedTrack): string {
  const name = track.title ?? track.lang ?? 'Untitled'
  const notes = [
    track.title ? track.lang : null,
    track.external ? 'separate file' : null,
    track.image ? 'pictures, no text' : null,
    // The title usually says it already.
    track.forced && !SIGNS.test(name) ? 'signs or forced only' : null,
  ].filter(Boolean)
  return `${track.id ?? '?'}: ${name}${notes.length ? ` · ${notes.join(' · ')}` : ''}`
}
