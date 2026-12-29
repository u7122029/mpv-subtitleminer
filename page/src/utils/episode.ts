// Pure rules for mining a whole episode: which words its lines hold, and what goes on
// each card.
import type { Highlight } from '../services/aiHighlights'
import type { Headword, Token } from '../services/yomitan'
import type { SentenceCardSettings, WordCardSettings } from '../types/settings'
import type { SubtitleMessage } from '../types/subtitles'
import { escapeHtml } from './wordCard.ts'
import { suggestYomitanMarker } from './yomitanMarkers.ts'

/** A subtitle line as mined: cleaned, on one line. */
export interface EpisodeLine {
  msg: SubtitleMessage
  text: string
  translation: string
}

/** A dictionary word where it first appears in the episode. */
export interface WordUse extends Headword {
  line: EpisodeLine
  /** The word as it's written there, and where. */
  surface: string
  offset: number
  count: number
}

export interface WordFinding extends WordUse {
  id: string
  kind: 'word' | 'expression'
  meaning: string
  /** Why AI thinks this isn't a word in the line. Flagged words start unticked. */
  flagged?: string
  /** The splitter's reading, if AI corrected it. */
  readingWas?: string
}

/** A sentence worth keeping for its context, picked by AI. */
export interface SentenceFinding {
  id: string
  kind: 'sentence'
  /** The first and last line, which are the same for a single line. */
  line: EpisodeLine
  last: EpisodeLine
  text: string
  translation: string
  highlight: Highlight
}

export type Finding = WordFinding | SentenceFinding

/** How far ahead the splitter looks for a match: enough for most proverbs. */
export const SCAN_LENGTH = 20

// Particles, copulas and auxiliaries. Dictionaries list them as words, but they'd fill
// every deck with cards that can't be learnt from one line.
const FUNCTION_WORDS = new Set(
  (
    'は が を に へ と で も の か ね よ な ぞ ぜ わ さ や し て ば ん っ ' +
    'から まで より だけ しか など ばかり ので のに けど けれど けれども って とか なら ' +
    'には では とは にも でも へは のは のが のを だ です ます た ない じゃ じゃあ だった でした ' +
    'ました ません たい れる られる せる させる てる ている でる ちゃう だろう でしょう ' +
    'かな よね だよ だね なの んだ のだ のです んです する いる ある なる この その あの どの ' +
    'これ それ あれ ここ そこ あそこ ああ うん ううん ええ えっ あっ おい ねえ さあ まあ'
  ).split(' '),
)
const SINGLE_KANA = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]$/u

export function isStudyWord(token: Token): boolean {
  const { surface, headword } = token
  if (!headword || !/\p{L}/u.test(surface)) return false
  if (SINGLE_KANA.test(surface) || SINGLE_KANA.test(headword.term)) return false
  return !FUNCTION_WORDS.has(surface) && !FUNCTION_WORDS.has(headword.term)
}

// The reading of a name or rare kanji, given in brackets after it: 五条(ごじょう).
const BRACKETED_READING =
  /(?<=[\p{Script=Han}々])[（(][\p{Script=Hiragana}\p{Script=Katakana}ー・\s]+[)）]/gu

export const wordKey = (word: Headword): string => `${word.term}|${word.reading}`

/**
 * Adds the study words in `tokens` to `uses`, keeping each word's first line and counting
 * the rest. `start` is where the tokens begin in the line.
 */
export function collectWords(
  uses: Map<string, WordUse>,
  line: EpisodeLine,
  tokens: readonly Token[],
  start = 0,
  count = 1,
): void {
  // Matched against the whole line, as `tokens` can be from a part of it.
  const readings = [...line.text.matchAll(BRACKETED_READING)]
  const isReading = (at: number) =>
    readings.some((r) => at >= r.index && at < r.index + r[0].length)
  let offset = start
  for (const token of tokens) {
    if (token.headword && isStudyWord(token) && !isReading(offset)) {
      const key = wordKey(token.headword)
      const known = uses.get(key)
      if (known) known.count += count
      else uses.set(key, { ...token.headword, line, surface: token.surface, offset, count })
    }
    offset += token.surface.length
  }
}

/** Combines findings that became the same word when a reading was corrected. */
export function mergeWords(words: readonly WordFinding[]): WordFinding[] {
  const merged = new Map<string, WordFinding>()
  for (const word of words) {
    const same = merged.get(word.id)
    merged.set(word.id, same ? { ...same, count: same.count + word.count } : word)
  }
  return [...merged.values()]
}

/** The sentences AI picked, as findings. Ones that repeat a sentence are dropped. */
export function sentenceFindings(
  lines: readonly EpisodeLine[],
  highlights: readonly Highlight[],
): SentenceFinding[] {
  const found = new Map<string, SentenceFinding>()
  for (const highlight of highlights) {
    const span = lines.slice(highlight.first, highlight.last + 1)
    const [line, last] = [span[0], span.at(-1)]
    if (!line || !last) continue
    const text = span.map((l) => l.text).join(' ')
    if (found.has(text)) continue
    // Neighbouring lines can share one translation line.
    const translation = [...new Set(span.map((l) => l.translation).filter(Boolean))].join(' ')
    const id = `sentence|${line.msg.uid}|${last.msg.uid}`
    found.set(text, { id, kind: 'sentence', line, last, text, translation, highlight })
  }
  return [...found.values()]
}

/** A usable Anki deck name. Anki drops quotes from names, and `::` would nest decks. */
export function deckNameFrom(title: string): string {
  return (
    title
      .replace(/["\p{Cc}]/gu, '')
      .replace(/:{2,}/g, ':')
      .trim() || 'Mined words'
  )
}

const MARKER = /\{([\w-]+)\}/g

// Markers about the page Yomitan was used on. Rendered through the API they'd describe
// the word alone, so they're filled in here.
function localMarkers(use: WordUse, title: string): Record<string, string> {
  const { text } = use.line
  const end = use.offset + use.surface.length
  const [prefix, body, suffix] = [
    text.slice(0, use.offset),
    text.slice(use.offset, end),
    text.slice(end),
  ].map(escapeHtml) as [string, string, string]
  const sentence = prefix + body + suffix
  return {
    'cloze-prefix': prefix,
    'cloze-body': body,
    'cloze-suffix': suffix,
    sentence,
    'sentence-furigana': `${prefix}<b>${body}</b>${suffix}`,
    'sentence-furigana-plain': `${prefix}<b>${body}</b>${suffix}`,
    'cloze-body-kana': body,
    'document-title': escapeHtml(title),
    'search-query': escapeHtml(use.term),
    url: '',
    screenshot: '',
    'clipboard-image': '',
    'clipboard-text': '',
    'popup-selection-text': '',
    'selection-text': '',
  }
}

/** What to put in each field: Yomitan's own setup for the note type, or guesses by name. */
export function fieldTemplates(
  fields: readonly string[],
  configured: Record<string, string> | null,
): Record<string, string> {
  return Object.fromEntries(
    fields.map((field) => [
      field,
      configured ? (configured[field] ?? '') : (suggestYomitanMarker(field)?.marker ?? ''),
    ]),
  )
}

/** The markers that Yomitan has to render for `templates`. */
export function yomitanMarkers(templates: Record<string, string>, use: WordUse): string[] {
  const local = localMarkers(use, '')
  const names = Object.values(templates).flatMap((t) => [...t.matchAll(MARKER)].map((m) => m[1]!))
  return [...new Set(names)].filter((name) => !(name in local))
}

export interface CardMedia {
  /** Ready to put in a field; empty when there's none. */
  audio: string
  image: string
}

export function wordCardFields(
  use: WordUse,
  word: WordCardSettings,
  templates: Record<string, string>,
  rendered: Record<string, string>,
  media: CardMedia,
  title: string,
): Record<string, string> {
  const values = { ...rendered, ...localMarkers(use, title) }
  const fields = Object.fromEntries(
    Object.entries(templates).map(([field, template]) => [
      field,
      template.replace(MARKER, (_, name: string) => values[name] ?? ''),
    ]),
  )
  const set = (field: string, value: string) => {
    if (field) fields[field] = value
  }
  set(
    word.sentenceField,
    `${values['cloze-prefix']}<b>${values['cloze-body']}</b>${values['cloze-suffix']}`,
  )
  set(word.secondaryField, escapeHtml(use.line.translation))
  set(word.audioField, media.audio)
  set(word.imageField, media.image)
  if (word.frontField && !fields[word.frontField]) set(word.frontField, escapeHtml(use.term))
  return fields
}

export function sentenceCardFields(
  finding: SentenceFinding,
  sentence: SentenceCardSettings,
  explanationField: string,
  media: CardMedia,
  metadata: string,
): Record<string, string> {
  const { phrase, meaning, explanation } = finding.highlight
  const fields: Record<string, string> = {}
  const set = (field: string, value: string) => {
    if (field && value) fields[field] = value
  }
  const heading = [phrase && `<b>${escapeHtml(phrase)}</b>`, escapeHtml(meaning)]
  set(explanationField, [heading.filter(Boolean).join(': '), escapeHtml(explanation)].join('<br>'))
  set(sentence.secondaryField, escapeHtml(finding.translation))
  set(sentence.audioField, media.audio)
  set(sentence.imageField, media.image)
  set(sentence.metadataField, escapeHtml(metadata))
  set(sentence.primaryField, escapeHtml(finding.text))
  return fields
}
