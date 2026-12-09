/** Human-friendly age for a duration in minutes: "just now", "12 min ago", "3 h ago", "5 d ago". */
export function formatAge(minutes: number): string {
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${Math.floor(minutes)} min ago`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h ago`
  return `${Math.floor(minutes / (60 * 24))} d ago`
}

/** Playback position as "m:ss.s", e.g. 83.25 → "1:23.3". */
export function formatTimestamp(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`
}
