// Which note fields each card section writes, and how they're guessed from field names.
import type { SentenceCardSettings, WordCardSettings } from '../types/settings'

export type CardSection = 'word' | 'sentence'
export interface FieldRow<K> {
  key: K
  label: string
  emptyLabel: string
  hint?: string
}

export type WordFieldKey = Extract<
  keyof WordCardSettings,
  | 'frontField'
  | 'sentenceField'
  | 'secondaryField'
  | 'audioField'
  | 'imageField'
  | 'extraExamplesField'
>
export type SentenceFieldKey = Extract<
  keyof SentenceCardSettings,
  'primaryField' | 'secondaryField' | 'audioField' | 'imageField' | 'metadataField'
>

// Word rows update an existing note ("Don't update"); sentence rows fill a new note ("Don't set").
export const wordFieldRows: FieldRow<WordFieldKey>[] = [
  {
    key: 'frontField',
    label: 'Front field',
    emptyLabel: 'Select…',
    hint: 'Used to find the target card',
  },
  {
    key: 'sentenceField',
    label: 'Sentence field',
    emptyLabel: "Don't update",
    hint: 'Filled from the primary column selection',
  },
  {
    key: 'secondaryField',
    label: 'Secondary sentence field',
    emptyLabel: "Don't update",
    hint: 'Filled from the secondary column selection',
  },
  { key: 'audioField', label: 'Audio field', emptyLabel: "Don't update" },
  { key: 'imageField', label: 'Image field', emptyLabel: "Don't update" },
  {
    key: 'extraExamplesField',
    label: 'Extra examples field',
    emptyLabel: 'Append to the fields above',
    hint: 'Where further sentences go when a card already has one',
  },
]

export const sentenceFieldRows: FieldRow<SentenceFieldKey>[] = [
  {
    key: 'primaryField',
    label: 'Primary sentence field',
    emptyLabel: 'Select…',
    hint: 'Filled from the primary column selection',
  },
  {
    key: 'secondaryField',
    label: 'Secondary sentence field',
    emptyLabel: "Don't set",
    hint: 'Filled from the secondary column selection',
  },
  { key: 'audioField', label: 'Audio field', emptyLabel: "Don't set" },
  { key: 'imageField', label: 'Image field', emptyLabel: "Don't set" },
  {
    key: 'metadataField',
    label: 'Metadata field',
    emptyLabel: "Don't set",
    hint: 'Filled from the media file name, as source:<file name>',
  },
]

// Field names auto-selected when a note type is picked, in priority order. Matching ignores
// case, spaces, "_" and "-". The first names match anki/README.md's note types.
export const wordFieldGuesses: Record<WordFieldKey, string[]> = {
  frontField: ['Expression', 'Word', 'Vocab', 'Term', 'Front'],
  sentenceField: ['Sentence', 'Example'],
  secondaryField: ['SentenceTranslation', 'SentenceMeaning', 'SentenceEnglish', 'Translation'],
  audioField: ['SentenceAudio'],
  imageField: ['Picture', 'Image', 'Screenshot'],
  extraExamplesField: ['MoreExamples', 'ExtraExamples', 'MoreSentences', 'Examples'],
}
export const sentenceFieldGuesses: Record<SentenceFieldKey, string[]> = {
  primaryField: ['Sentence', 'Front', 'Text', 'Expression'],
  secondaryField: ['Translation', 'SentenceTranslation', 'Meaning', 'Back'],
  audioField: ['Audio', 'SentenceAudio', 'Sound'],
  imageField: ['Picture', 'Image', 'Screenshot'],
  metadataField: ['Source', 'Metadata'],
}

/** Where a sentence card can hold an explanation of the sentence. */
export const explanationFieldGuesses = ['Notes', 'Explanation', 'Note', 'Comment', 'Hint']

const normalizeFieldName = (name: string) => name.toLowerCase().replace(/[\s_-]/g, '')

/** The first candidate present in `fields`, or ''. */
export function guessField(fields: readonly string[], candidates: readonly string[]): string {
  for (const candidate of candidates) {
    const match = fields.find((f) => normalizeFieldName(f) === normalizeFieldName(candidate))
    if (match) return match
  }
  return ''
}

/** Guesses every mapped field of a section for a note type with `fields`. */
export function guessWordFields(fields: readonly string[]): Pick<WordCardSettings, WordFieldKey> {
  return Object.fromEntries(
    wordFieldRows.map((row) => [row.key, guessField(fields, wordFieldGuesses[row.key])]),
  ) as Pick<WordCardSettings, WordFieldKey>
}
export function guessSentenceFields(
  fields: readonly string[],
): Pick<SentenceCardSettings, SentenceFieldKey> {
  return Object.fromEntries(
    sentenceFieldRows.map((row) => [row.key, guessField(fields, sentenceFieldGuesses[row.key])]),
  ) as Pick<SentenceCardSettings, SentenceFieldKey>
}

/** Splits a free-text tag input into Anki's space-separated tag list. */
export function parseTags(value: string): string[] {
  return value.split(/\s+/).filter(Boolean)
}

/** Parses a comma- or space-separated port list, keeping only valid ports. */
export function parsePorts(raw: string): number[] {
  return raw
    .split(/[\s,]+/)
    .map((v) => parseInt(v, 10))
    .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535)
}
