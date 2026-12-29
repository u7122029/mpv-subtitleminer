/** A subtitle track, from the server's `tracks` message. */
export interface LoadedTrack {
  id: number | null
  title: string | null
  lang: string | null
  codec: string | null
  /** Marked for signs, songs or foreign speech only, so mostly empty. */
  forced: boolean
  /** Pictures of text: shown in mpv, but with no lines to read. */
  image: boolean
  /** Loaded from a separate file (then `file` is its path or URL) rather than the video. */
  external: boolean
  file: string | null
}

/** What the server reports about itself on connect (the `server_info` message). */
export interface ServerInfo {
  version: string
  ffmpegFound: boolean
  ffmpegVersion: string | null
  /**
   * The server can install a release over itself (it was put in mpv's config folder by the
   * installer, and this page is on the same computer). False for servers before v0.4.0.
   */
  canUpdate: boolean
  /**
   * mpv is still running the script from before an update, so its keys, subtitle button and
   * the track menus don't work as they should until mpv is restarted.
   */
  restartMpv: boolean
}
