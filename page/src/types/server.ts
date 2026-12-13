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
}
