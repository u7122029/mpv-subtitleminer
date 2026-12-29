export type SubtitleTrack = 'primary' | 'secondary'

export interface EncodedMedia {
  data: Blob
  extension: string
  url?: string
}

export interface SubtitleMessage {
  session: string
  id: number
  subtitle: string
  track: SubtitleTrack
  /** mpv's id of the track the line came from. Null in transcripts and from older servers. */
  trackId: number | null
  time_pos: number
  sub_start: number
  sub_end: number
  // ASS Style field; mpv reports SRT lines as "Default". Empty for non-ASS tracks.
  style: string
  // ASS Name/Actor field; empty when unset or for non-ASS tracks.
  name: string
  thumbnail?: EncodedMedia
  audio?: EncodedMedia
  sourcePort: number
  uid: string
}

/** The primary and secondary column selections of one player, kept together. */
export interface Selection {
  primary: Set<string>
  secondary: Set<string>
}
