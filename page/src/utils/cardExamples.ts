/**
 * Reading and rewriting the example sentences stored on a word card.
 *
 * A card holds its examples in one of two layouts, depending on whether an
 * "extra examples" field is set up:
 *
 * - With one: example #1 lives in the main sentence / translation / audio / image
 *   fields, and every further example is a `<div class="ex">` block in the extra field.
 * - Without one: fields use aligned <br> slots, including empty positions.
 *   Older audio fields can also contain a sequence of sound tags.
 */

// Shared with the note-type installer, which converts examples saved before players were used.
import { soundToPlayer } from '../../../anki/note-types-core.mjs'

export interface ExampleFieldNames {
  sentenceField: string
  secondaryField: string
  audioField: string
  imageField: string
  extraExamplesField: string
}

/** One example as stored on the card (HTML / Anki field markup). */
export interface CardExample {
  sentence: string
  translation: string
  /** `[sound:…]` tags, or `<audio>` players in extra-example blocks. */
  audio: string[]
  /** `<img …>` tags. */
  images: string[]
}

/** The values to write for an example. Empty strings mean "none". */
export interface NewExample {
  sentence: string
  translation: string
  audio: string
  image: string
}

type FieldGetter = (field: string) => string

const SOUND_RE = /\[sound:[^\]]*\]/g
// Extra-example blocks store their audio as a player rather than [sound:…], because Anki
// autoplays every [sound:…] on a side, even inside a collapsed pane on the front.
const AUDIO_RE = /\[sound:[^\]]*\]|<audio\b[^>]*>(?:\s*<\/audio>)?/gi
const IMG_RE = /<img\b[^>]*>/gi
const BR_RE = /<br\s*\/?>/i

const hasContent = (html: string) => html.replace(/&nbsp;|\s/g, '') !== ''
const sounds = (html: string) => html.match(SOUND_RE) ?? []
const audioTags = (html: string) => html.match(AUDIO_RE) ?? []
const images = (html: string) => html.match(IMG_RE) ?? []
const lines = (html: string) => (hasContent(html) ? html.split(BR_RE) : [])

const exampleHasContent = (ex: CardExample) =>
  hasContent(ex.sentence) || hasContent(ex.translation) || ex.audio.length + ex.images.length > 0

/** Top-level `.ex` blocks of the extra-examples field, in order. */
function exampleBlocks(body: HTMLElement): Element[] {
  return Array.from(body.querySelectorAll('div.ex')).filter(
    (el) => !el.parentElement?.closest('.ex'),
  )
}

const parseHtml = (html: string) => new DOMParser().parseFromString(html, 'text/html').body

/**
 * The self-contained block an example is stored as in the extra-examples field. Its
 * `[sound:…]` audio is written as an `<audio>` player (see AUDIO_RE).
 */
export function exampleBlock(ex: NewExample): string {
  const audio = soundToPlayer(ex.audio)
  let block = ''
  if (ex.sentence) block += `<div class="ex-sentence">${ex.sentence}</div>`
  if (ex.translation) block += `<div class="ex-translation">${ex.translation}</div>`
  if (audio || ex.image) block += `<div class="ex-media">${audio}${ex.image}</div>`
  return block ? `<div class="ex">${block}</div>` : ''
}

export function readExamples(get: FieldGetter, names: ExampleFieldNames): CardExample[] {
  const { sentenceField, secondaryField, audioField, imageField, extraExamplesField } = names
  const value = (field: string) => (field ? get(field) : '')

  if (extraExamplesField) {
    const main: CardExample = {
      sentence: value(sentenceField),
      translation: value(secondaryField),
      audio: sounds(value(audioField)),
      images: images(value(imageField)),
    }
    const extra = value(extraExamplesField)
    const blocks = hasContent(extra) ? exampleBlocks(parseHtml(extra)) : []
    const extras = blocks.map((block): CardExample => {
      const media = block.querySelector('.ex-media')?.innerHTML ?? ''
      return {
        sentence: block.querySelector('.ex-sentence')?.innerHTML ?? '',
        translation: block.querySelector('.ex-translation')?.innerHTML ?? '',
        audio: audioTags(media),
        images: images(media),
      }
    })
    // Keep the main example as #1 whenever there are extra ones, so the numbering
    // matches the card even if its main fields were emptied.
    return extras.length > 0 || exampleHasContent(main) ? [main, ...extras] : []
  }

  const { columns, count, issue } = alignedFields(get, names)
  if (issue) return []
  return Array.from({ length: count }, (_, i) => ({
    sentence: columns.sentence[i] ?? '',
    translation: columns.translation[i] ?? '',
    audio: sounds(columns.audio[i] ?? ''),
    images: images(columns.image[i] ?? ''),
  }))
}

// An empty field has no constraints. A populated field must account for every
// position, including missing translations and media between other examples.
function alignedFields(get: FieldGetter, names: ExampleFieldNames) {
  const slots = (field: string, media?: RegExp) => {
    const raw = field ? get(field) : ''
    if (!hasContent(raw)) return []
    if (media && !BR_RE.test(raw) && !hasContent(raw.replace(media, ''))) {
      const tags = raw.match(media) ?? []
      if (tags.length > 1) return tags
    }
    return lines(raw).map((part) => (hasContent(part) ? part : ''))
  }
  const columns = {
    sentence: slots(names.sentenceField),
    translation: slots(names.secondaryField),
    audio: slots(names.audioField, SOUND_RE),
    image: slots(names.imageField, IMG_RE),
  }
  const fields = {
    sentence: names.sentenceField,
    translation: names.secondaryField,
    audio: names.audioField,
    image: names.imageField,
  }
  const keys = Object.keys(columns) as (keyof NewExample)[]
  const count = Math.max(...keys.map((k) => columns[k].length))
  const short = keys.find((k) => columns[k].length && columns[k].length !== count)
  const issue = short
    ? `${fields[short]} has ${columns[short].length} of ${count} example slots. Add blank lines for missing values in Anki before editing.`
    : ''
  return { columns, fields, keys, count, issue }
}

export function alignmentIssue(get: FieldGetter, names: ExampleFieldNames): string {
  return names.extraExamplesField ? '' : alignedFields(get, names).issue
}

function editAligned(
  get: FieldGetter,
  names: ExampleFieldNames,
  position: number | 'append',
  ex?: NewExample,
) {
  const { columns, fields, keys, count, issue } = alignedFields(get, names)
  if (issue) throw new Error(issue)
  const append = position === 'append'
  const index = append ? count : position
  if (index < 0 || (!append && index >= count)) throw new Error('Example no longer on card')
  const updates: Record<string, string> = {}
  if (append && !keys.some((k) => fields[k] && ex?.[k])) return updates
  for (const key of keys) {
    const field = fields[key]
    if (!field) continue
    const parts = columns[key]
    if (!parts.length && !ex?.[key]) continue
    if (!ex) parts.splice(index, 1)
    else {
      if (!append && !ex[key] && (key === 'audio' || key === 'image')) continue
      while (parts.length < index) parts.push('')
      parts[index] = ex[key]
    }
    updates[field] = parts.some(Boolean) ? parts.map((v) => v || '&nbsp;').join('<br>') : ''
  }
  return updates
}

export function appendExample(
  get: FieldGetter,
  names: ExampleFieldNames,
  ex: NewExample,
): Record<string, string> {
  const extra = names.extraExamplesField
  if (extra) {
    const block = exampleBlock(ex)
    return block ? { [extra]: get(extra) + block } : {}
  }
  return editAligned(get, names, 'append', ex)
}

/**
 * Field updates that overwrite example `index` (0-based) of the card with `ex`,
 * leaving its other examples as they are.
 *
 * The example's sentence and translation are replaced outright (a missing translation
 * clears the old one). Its audio and screenshot are replaced when new ones are given;
 * otherwise the old ones stay.
 */
export function overwriteExample(
  get: FieldGetter,
  names: ExampleFieldNames,
  index: number,
  ex: NewExample,
): Record<string, string> {
  const { sentenceField, secondaryField, audioField, imageField, extraExamplesField } = names
  const updates: Record<string, string> = {}

  if (extraExamplesField && index > 0) {
    const body = parseHtml(get(extraExamplesField))
    const block = exampleBlocks(body)[index - 1]
    if (!block) throw new Error(`Example #${index + 1} is no longer on the card`)
    const media = block.querySelector('.ex-media')?.innerHTML ?? ''
    const replacement = exampleBlock({
      ...ex,
      audio: ex.audio || audioTags(media).join(''),
      image: ex.image || images(media).join(''),
    })
    if (replacement) block.outerHTML = replacement
    else block.remove()
    updates[extraExamplesField] = body.innerHTML
    return updates
  }

  if (extraExamplesField) {
    // Example #1: the main fields hold only this example.
    if (sentenceField) updates[sentenceField] = ex.sentence
    if (secondaryField) updates[secondaryField] = ex.translation
    if (audioField && ex.audio) updates[audioField] = ex.audio
    if (imageField && ex.image) updates[imageField] = ex.image
    return updates
  }

  return editAligned(get, names, index, ex)
}

/** `<audio src="x">` players → `[sound:x]`, the form the main audio field uses. */
function playersToSounds(tags: string[]): string {
  return tags
    .map((tag) => {
      if (tag.startsWith('[sound:')) return tag
      const name = mediaFilename(tag)
      return name ? `[sound:${name}]` : ''
    })
    .join('')
}

/**
 * Field updates that delete example `index` (0-based) from the card; later examples move
 * up one place.
 *
 * With an extra-examples field, deleting example #1 moves example #2 (if any) into the
 * main fields, so the card keeps a main example. The media files stay in Anki's media
 * folder (Tools → Check Media removes unused ones).
 */
export function deleteExample(
  get: FieldGetter,
  names: ExampleFieldNames,
  index: number,
): Record<string, string> {
  const { sentenceField, secondaryField, audioField, imageField, extraExamplesField } = names
  const updates: Record<string, string> = {}
  const missing = () => new Error(`Example #${index + 1} is no longer on the card`)
  if (!extraExamplesField) return editAligned(get, names, index)
  if (index < 0 || index >= readExamples(get, names).length) throw missing()

  // The remaining layout uses separate example blocks.
  const body = parseHtml(get(extraExamplesField))
  const blocks = exampleBlocks(body)

  if (index > 0) {
    const block = blocks[index - 1]
    if (!block) throw missing()
    block.remove()
    updates[extraExamplesField] = body.innerHTML.trim()
    return updates
  }

  // Example #1: promote the first extra example into the main fields, or clear them.
  const next = blocks[0]
  const media = next?.querySelector('.ex-media')?.innerHTML ?? ''
  if (sentenceField) {
    updates[sentenceField] = next?.querySelector('.ex-sentence')?.innerHTML ?? ''
  }
  if (secondaryField) {
    updates[secondaryField] = next?.querySelector('.ex-translation')?.innerHTML ?? ''
  }
  if (audioField) updates[audioField] = playersToSounds(audioTags(media))
  if (imageField) updates[imageField] = images(media).join('')
  if (next) {
    next.remove()
    updates[extraExamplesField] = body.innerHTML.trim()
  }
  return updates
}

/** Media filename of a `[sound:…]`, `<audio src="…">` or `<img src="…">` tag. */
export function mediaFilename(tag: string): string | null {
  const sound = /^\[sound:([^\]]*)\]$/.exec(tag)
  if (sound) return sound[1] ?? null
  const el = parseHtml(tag).querySelector('img, audio')
  return el?.getAttribute('src') ?? null
}

export interface TextSegment {
  text: string
  bold: boolean
}

/**
 * Plain-text view of a field's HTML, split into bold / normal runs so the looked-up
 * word can be shown highlighted without rendering the card's HTML in the page.
 * Furigana readings (`<rt>`) are dropped.
 */
export function textSegments(html: string): TextSegment[] {
  const segments: TextSegment[] = []
  const walk = (node: Node, bold: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? ''
      if (!text) return
      const last = segments.at(-1)
      if (last && last.bold === bold) last.text += text
      else segments.push({ text, bold })
      return
    }
    if (!(node instanceof Element)) return
    const tag = node.tagName
    if (tag === 'RT' || tag === 'RP' || tag === 'SCRIPT' || tag === 'STYLE') return
    if (tag === 'BR') return walk(document.createTextNode(' '), bold)
    const isBold = bold || tag === 'B' || tag === 'STRONG'
    node.childNodes.forEach((child) => walk(child, isBold))
  }
  walk(parseHtml(html.replace(SOUND_RE, '')), false)
  const first = segments[0]
  if (first) first.text = first.text.trimStart()
  const last = segments.at(-1)
  if (last) last.text = last.text.trimEnd()
  return segments.filter((s) => s.text !== '')
}
