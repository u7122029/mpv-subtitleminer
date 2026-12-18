/**
 * @param original - The existing sentence
 * @param updated - The new sentence text without tags
 * @returns The updated sentence with HTML tags
 */
export function preserveHtmlTags(original: string, updated: string): string {
  if (!original || !updated) {
    return updated
  }

  const text = updated.trim()
  const spans: { start: number; end: number; segment: TaggedSegment }[] = []
  // Search only the input text. Injecting tags during matching would make both
  // earlier highlights and their attributes available to subsequent matches.
  for (const segment of extractTaggedSegments(original)) {
    const word = segment.innerText.trim()
    if (!word) continue
    for (let start = text.indexOf(word); start !== -1; start = text.indexOf(word, start + 1)) {
      const end = start + word.length
      if (spans.some((s) => s.start < end && s.end > start)) continue
      spans.push({ start, end, segment })
      break
    }
  }
  let result = text
  for (const { start, end, segment } of spans.sort((a, b) => b.start - a.start)) {
    result =
      result.slice(0, start) +
      segment.openTag +
      text.slice(start, end) +
      segment.closeTag +
      result.slice(end)
  }
  return result
}

interface TaggedSegment {
  openTag: string
  closeTag: string
  innerText: string
}

/**
 * Finds all HTML tag pairs and their contents in a string.
 * Handles tags like <b>, <strong>, <span class="...">, etc.
 */
function extractTaggedSegments(text: string): TaggedSegment[] {
  const segments: TaggedSegment[] = []

  // Match opening tag, content, closing tag
  // Group 1: full opening tag, Group 2: tag name, Group 3: inner content
  const pattern = /<([a-zA-Z][a-zA-Z0-9]*)(?:\s[^>]*)?>([^<]*)<\/\1>/g

  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const tagName = match[1]
    const openTag = match[0].substring(0, match[0].indexOf('>') + 1)
    const innerText = match[2] ?? ''
    const closeTag = `</${tagName}>`

    segments.push({ openTag, closeTag, innerText })
  }

  return segments
}
