// Pure rules for writing a selection to a word card. Each takes the card settings the
// write was prepared with, never the live settings.
import type { NoteInfo } from '../services/ankiConnect'
import type { SentenceCardSettings, WordCardSettings } from '../types/settings'
import { alignmentIssue, appendExample, readExamples, type CardExample } from './cardExamples.ts'
import { preserveHtmlTags } from './htmlUtils.ts'

/**
 * - fill: write the card's main sentence, translation, audio and image fields.
 * - append: keep them and add the selection as one more example.
 * - overwrite: replace one chosen example and keep the others.
 */
export type ExampleMode = 'fill' | 'append' | 'overwrite'

export const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const fieldGetter =
  (note: NoteInfo) =>
  (field: string): string =>
    note.fields[field]?.value ?? ''

const fieldHasContent = (note: NoteInfo, field: string) =>
  !!field && (note.fields[field]?.value ?? '').replace(/&nbsp;|\s/g, '') !== ''

/** Whether the app has mined this card before: it has a translation, media or extra example. */
export function isAlreadyMined(note: NoteInfo, word: WordCardSettings): boolean {
  const { secondaryField, audioField, imageField, extraExamplesField } = word
  return [secondaryField, audioField, imageField, extraExamplesField].some((f) =>
    fieldHasContent(note, f),
  )
}

/** The examples the card holds: the main one plus any extra ones. */
export const noteExamples = (note: NoteInfo, word: WordCardSettings): CardExample[] =>
  readExamples(fieldGetter(note), word)

export const alignmentWarning = (note: NoteInfo, word: WordCardSettings): string =>
  alignmentIssue(fieldGetter(note), word)

/** A card mined before gets another example; a fresh Yomitan card gets filled. */
export const defaultExampleMode = (note: NoteInfo | null, word: WordCardSettings): ExampleMode =>
  note && (isAlreadyMined(note, word) || noteExamples(note, word).length > 1) ? 'append' : 'fill'

/**
 * Bolds the looked-up word in an example: reuses the bold markup Yomitan put in the card's
 * main sentence when that text recurs, otherwise bolds the card's front if it appears.
 */
export function highlightInExample(
  note: NoteInfo,
  sentenceHtml: string,
  word: WordCardSettings,
): string {
  const { sentenceField, frontField } = word
  const mainSentence = sentenceField ? (note.fields[sentenceField]?.value ?? '') : ''
  const withBold = preserveHtmlTags(mainSentence, sentenceHtml)
  if (/<b>/i.test(withBold)) return withBold
  const front = frontField
    ? (note.fields[frontField]?.value ?? '').replace(/<[^>]*>/g, '').trim()
    : ''
  const at = front ? sentenceHtml.indexOf(front) : -1
  if (at === -1) return sentenceHtml
  return `${sentenceHtml.slice(0, at)}<b>${front}</b>${sentenceHtml.slice(at + front.length)}`
}

/** Field updates that add one more example, leaving the existing ones untouched. */
export function buildAppendUpdates(
  note: NoteInfo,
  word: WordCardSettings,
  values: { sentence: string; translation: string; audio: string; image: string },
): Record<string, string> {
  return appendExample(fieldGetter(note), word, {
    sentence: values.sentence ? highlightInExample(note, escapeHtml(values.sentence), word) : '',
    translation: escapeHtml(values.translation),
    audio: values.audio,
    image: values.image,
  })
}

/** Plain text of the card's front, or its first non-empty field, for labels. */
export function cardLabel(note: NoteInfo, frontField: string, max = 50): string {
  const front = frontField ? note.fields[frontField] : undefined
  let text = front ? front.value : (Object.values(note.fields).find((f) => f.value)?.value ?? '')
  text = text.replace(/<[^>]*>/g, '').trim()
  return text.length > max ? text.slice(0, max) + '…' : text
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i])

/** Whether two examples read from a card are the same. */
export function sameExample(a: CardExample | undefined, b: CardExample | undefined): boolean {
  if (!a || !b) return a === b
  return (
    a.sentence === b.sentence &&
    a.translation === b.translation &&
    sameList(a.audio, b.audio) &&
    sameList(a.images, b.images)
  )
}

// The settings that decide where and what a write changes. Limits checked before the
// write, such as the card age, aren't part of it.
const WORD_WRITE_KEYS = [
  'deck',
  'noteType',
  'frontField',
  'sentenceField',
  'secondaryField',
  'audioField',
  'imageField',
  'extraExamplesField',
] as const satisfies readonly (keyof WordCardSettings)[]
const SENTENCE_WRITE_KEYS = [
  'deck',
  'noteType',
  'primaryField',
  'secondaryField',
  'audioField',
  'imageField',
  'metadataField',
] as const satisfies readonly (keyof SentenceCardSettings)[]

export function sameWordConfig(a: WordCardSettings, b: WordCardSettings): boolean {
  return WORD_WRITE_KEYS.every((k) => a[k] === b[k]) && sameList(a.tags, b.tags)
}
export function sameSentenceConfig(a: SentenceCardSettings, b: SentenceCardSettings): boolean {
  return SENTENCE_WRITE_KEYS.every((k) => a[k] === b[k]) && sameList(a.tags, b.tags)
}
