// Parsing of the JSON messages the server sends.
import { isJsonObject, type JsonObject, type JsonValue } from '../types/json.ts'
import type { LoadedTrack } from '../types/server'
import type { SubtitleMessage, SubtitleTrack } from '../types/subtitles'

export function asNumber(value: JsonValue | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function asString(value: JsonValue | undefined): string | null {
  return typeof value === 'string' ? value : null
}

export function parseLoadedTrack(value: JsonValue | undefined): LoadedTrack | null {
  if (value === undefined || !isJsonObject(value)) return null
  return {
    id: asNumber(value.id),
    title: asString(value.title),
    lang: asString(value.lang),
    codec: asString(value.codec),
    forced: value.forced === true,
    image: value.image === true,
    external: value.external === true,
    file: asString(value.file),
  }
}

/** Every subtitle track of the file, or null from servers that don't list them. */
export function parseAvailableTracks(value: JsonValue | undefined): LoadedTrack[] | null {
  if (!Array.isArray(value)) return null
  return value.map(parseLoadedTrack).filter((track): track is LoadedTrack => track !== null)
}

/** A subtitle line from `port`'s server session `session`, or null if malformed. */
export function parseSubtitleMessage(
  d: JsonObject,
  port: number,
  session: string,
): SubtitleMessage | null {
  const id = asNumber(d.id)
  const subtitle = asString(d.subtitle)
  const sub_start = asNumber(d.sub_start)
  const sub_end = asNumber(d.sub_end)
  if (id === null || subtitle === null || sub_start === null || sub_end === null) return null
  const track: SubtitleTrack = d.track === 'secondary' ? 'secondary' : 'primary'
  return {
    id,
    subtitle,
    track,
    trackId: asNumber(d.track_id),
    time_pos: asNumber(d.time_pos) ?? sub_start,
    sub_start,
    sub_end,
    style: asString(d.style) ?? '',
    name: asString(d.name) ?? '',
    sourcePort: port,
    session,
    // Unique across players and server restarts on the same port.
    uid: `${port}-${session}-${id}`,
  }
}
