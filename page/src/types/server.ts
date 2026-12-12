/** What the server reports about itself on connect (the `server_info` message). */
export interface ServerInfo {
  version: string
  ffmpegFound: boolean
  ffmpegVersion: string | null
}
