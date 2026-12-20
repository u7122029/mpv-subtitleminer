// The page's media: the one place that requests screenshots and audio from the servers,
// caches the results to a size budget, owns their object URLs, and attaches them to lines.
// A cached clip is revoked and detached when it's evicted, its line leaves the timeline,
// its player goes away, or the media settings change.
import { MediaCache } from '../utils/mediaCache.ts'
import { useMediaRequests, type MediaPriority } from './useMediaRequests.ts'
import type { JsonObject } from '../types/json'
import type { EncodedMedia, SubtitleMessage } from '../types/subtitles'

export type MediaKind = 'audio' | 'thumbnail'

// Type aliases rather than interfaces, so they're assignable to JsonObject.
export type ImageParams = {
  image_config: {
    mpv: string | null
    format: string
    quality: number
    is_animated: boolean
    size: string
    advanced_args: string | null
  }
}

export type AudioParams = {
  offset_start: number
  offset_end: number
  audio_config: {
    format: string
    quality: number
    filters: string
    normalize: boolean
    fade_in_ms: number
    fade_out_ms: number
    advanced_args: string | null
  }
}

/** One piece of media: a line's (or a range's) screenshot or audio, with its settings. */
export interface MediaSpec {
  type: MediaKind
  line: SubtitleMessage
  /** The last line of a range. */
  end?: SubtitleMessage
  /** Sent to the server. Reuse the same object while the settings are unchanged. */
  params: ImageParams | AudioParams
  /** The playhead to capture from mpv, or null to have ffmpeg encode it. */
  frame: number | null
  /** Made with unsaved settings: shared while pending, but not cached or attached. */
  preview?: boolean
}

interface Cached {
  data: Blob
  media: EncodedMedia
  line?: { msg: SubtitleMessage; type: MediaKind }
}

const AUDIO_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  opus: 'audio/ogg; codecs=opus',
  m4a: 'audio/mp4',
}

/** The file extension and MIME type for media made with `params`. */
export function mediaFormat(params: ImageParams | AudioParams): {
  extension: string
  mime: string
} {
  const image = 'image_config' in params
  const extension =
    (image ? params.image_config.format : params.audio_config.format)
      .toLowerCase()
      .replace(/^\.+/, '')
      .replace(/_animated$/, '')
      .replace(/^jpeg$/, 'jpg') || (image ? 'jpg' : 'mp3')
  if (!/^[a-z0-9]+$/.test(extension)) throw new Error('Invalid media extension')
  const mime = image
    ? 'image/' + (extension === 'jpg' ? 'jpeg' : extension)
    : (AUDIO_TYPES[extension] ?? 'audio/' + extension)
  return { extension, mime }
}

interface MediaStoreOptions {
  send: (payload: JsonObject, port: number) => boolean
  /** Whether `line` is still on its player's timeline (else results aren't kept). */
  isShown: (line: SubtitleMessage) => boolean
  maxBytes: number
}

export interface MediaStore {
  /** Identifies `spec`: line (with player and server session), range, settings, frame. */
  key: (spec: MediaSpec) => string
  /** Request keys someone is waiting on (prefetches aren't shown as loading). */
  loading: Record<string, number>
  load: (spec: MediaSpec, priority?: MediaPriority) => Promise<EncodedMedia>
  /** A prefetch of `key` is no longer wanted; see `useMediaRequests.abandon`. */
  release: (key: string) => void
  forgetLine: (uid: string) => void
  forgetPort: (port: number) => void
  /** Fails pending requests (for `port`, or all) and keeps what's cached. */
  cancel: (reason: string, port?: number) => void
  /** Fails pending requests and drops everything cached. */
  clear: (reason: string) => void
  receive: (reply: JsonObject, port: number) => void
  receiveBinary: (frame: Blob, port: number) => Promise<void>
  readonly cachedBytes: number
}

export function useMediaStore({ send, isShown, maxBytes }: MediaStoreOptions): MediaStore {
  const requests = useMediaRequests(send)
  const cache = new MediaCache<Cached>(maxBytes, (_key, entry) => {
    if (entry.media.url) URL.revokeObjectURL(entry.media.url)
    const line = entry.line
    if (line && line.msg[line.type]?.data === entry.media.data) line.msg[line.type] = undefined
  })
  // Keys are `kind|line uid|end line id|settings|frame`; the uid is `port-session-id`.
  const lineUid = (key: string): string => key.split('|')[1] ?? ''
  const configs = new WeakMap<object, string>()
  const config = (params: object): string => {
    let json = configs.get(params)
    if (json === undefined) {
      json = JSON.stringify(params)
      configs.set(params, json)
    }
    return json
  }

  const key = (spec: MediaSpec): string =>
    `${spec.type}|${spec.line.uid}|${spec.end?.id ?? ''}|${config(spec.params)}|${spec.frame ?? ''}`

  async function load(spec: MediaSpec, priority: MediaPriority = 'normal'): Promise<EncodedMedia> {
    const { type, line, end, params, preview } = spec
    const id = key(spec)
    const attach = !end && !preview
    const cached = preview ? undefined : cache.get(id)
    if (cached) {
      if (attach) line[type] = cached.media
      return cached.media
    }
    const { extension, mime } = mediaFormat(params)
    const kind = type === 'audio' && end ? 'audio_range' : type
    const payload: JsonObject = {
      request: kind,
      ...(line.session ? { session_id: line.session } : {}),
      ...(kind === 'audio_range' ? { start_id: line.id } : { id: line.id }),
      ...(end ? { end_id: end.id } : {}),
      ...params,
    }
    const raw = await requests.request(
      id,
      line.sourcePort,
      payload,
      (end ?? line).sub_end - line.sub_start,
      'image_config' in params && params.image_config.is_animated,
      priority,
    )
    // Consumers sharing a request all get here: only the first caches it.
    const existing = preview ? undefined : cache.get(id)
    if (existing) return existing.media
    const data = raw.slice(0, raw.size, mime)
    const media: EncodedMedia = { data, extension }
    // A reply for a line that has left the timeline, or for an old server session (whose
    // line ids differ), isn't cached or shown.
    if (!preview && isShown(line)) {
      if (attach && type === 'thumbnail') media.url = URL.createObjectURL(data)
      cache.set(id, { data, media, line: attach ? { msg: line, type } : undefined })
      if (attach) line[type] = media
    }
    return media
  }

  return {
    key,
    loading: requests.loadingMedia,
    load,
    release: requests.abandon,
    forgetLine: (uid) => cache.deleteWhere((k) => lineUid(k) === uid),
    forgetPort: (port) => cache.deleteWhere((k) => lineUid(k).startsWith(`${port}-`)),
    cancel: requests.cancel,
    clear: (reason) => {
      requests.cancel(reason)
      cache.clear()
    },
    receive: requests.receive,
    receiveBinary: requests.receiveBinary,
    get cachedBytes() {
      return cache.totalBytes
    },
  }
}
