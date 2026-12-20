// Subtitle text and file name clean-up from Settings → Display & text.
import type { DisplaySettings } from '../types/settings'

/** Removes matches of `pattern`. An invalid pattern leaves the text unchanged. */
export function applyCleanRegex(text: string, pattern: string, enabled: boolean): string {
  if (!enabled || !pattern) return text
  try {
    return text.replace(new RegExp(pattern, 'gm'), '').trim()
  } catch {
    return text
  }
}

/** A title from a media path: its file name without extension, minus the filename regex. */
export function titleFromMediaPath(mediaPath: string, display: DisplaySettings): string {
  const filename = mediaPath.replace(/\\/g, '/').split('/').pop() ?? mediaPath
  let title = filename.replace(/\.[^.]+$/, '')
  const { mediaFilenameRegex, mediaFilenameRegexEnabled } = display
  if (mediaFilenameRegexEnabled && mediaFilenameRegex) {
    try {
      title = title.replace(new RegExp(mediaFilenameRegex, 'g'), '').trim()
    } catch {
      // Invalid regex: use the raw title.
    }
  }
  return title.trim()
}
