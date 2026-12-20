// The one write path for mining. Page actions, mpv shortcuts and offline replay all build a
// Draft and commit it here, through a small interface to the note store.
import type { NoteInfo } from './ankiConnect'
import { AnkiUnavailable } from './ankiConnect.ts'
import type { Draft, Upload } from '../composables/useOfflineQueue'
import type { SentenceCardSettings, WordCardSettings } from '../types/settings'
import { alignmentIssue, overwriteExample } from '../utils/cardExamples.ts'
import { preserveHtmlTags } from '../utils/htmlUtils.ts'
import {
  alignmentWarning,
  buildAppendUpdates,
  defaultExampleMode,
  escapeHtml,
  fieldGetter,
  highlightInExample,
  noteExamples,
  sameExample,
  sameSentenceConfig,
  sameWordConfig,
} from '../utils/wordCard.ts'

/** Stopped before writing: the user declined, or the selection or settings changed. */
export class MiningCancelled extends Error {}
/** Stopped before writing because it needs a confirmation that only the page can give. */
export class NeedsReview extends MiningCancelled {}
/** The destination card is missing or was changed in Anki. Nothing was written. */
export class DestinationConflict extends Error {}
/** Contact with Anki was lost after the write was sent, so it may or may not have happened. */
export class UnknownOutcome extends Error {}

/** What a commit needs from Anki. */
export interface NoteStore {
  ping: () => Promise<void>
  getNote: (noteId: number) => Promise<NoteInfo | null>
  getLastNote: (noteType: string, deck: string) => Promise<NoteInfo | null>
  storeMedia: (filename: string, data: Blob) => Promise<string>
  addNote: (
    deck: string,
    noteType: string,
    fields: Record<string, string>,
    tags: string[],
  ) => Promise<number>
  /** Updates fields and records the change for undo. Undefined when nothing changed. */
  writeFields: (
    note: NoteInfo,
    fields: Record<string, string>,
    label: string,
  ) => Promise<{ id: number; noteId: number } | undefined>
  addTags: (noteIds: number[], tags: string) => Promise<void>
}

export interface CommitContext {
  store: NoteStore
  /** The saved settings now; the write stops if they no longer match the draft's. */
  current: () => { word: WordCardSettings; sentence: SentenceCardSettings }
  duplicate: (text: string, queued: boolean, replacing?: number) => Promise<boolean>
  /** Mined markers for a new card. */
  added: (note: NoteInfo) => void
  /** Asks the user. Absent for shortcuts and automatic replay, which then need review. */
  confirm?: (message: string) => boolean
  /** Throws `MiningCancelled` if the page state the write was prepared from has changed. */
  check: () => void
  /** Runs just before the write is sent. */
  beforeWrite: () => Promise<void> | void
  /** Replaying a saved draft: the target must still match what was shown. */
  queued: boolean
  /** The target to confirm when a draft was saved without one. */
  fallbackTarget?: () => NoteInfo | null
  warn: (message: string) => void
}

export interface CommitResult {
  /** The new note's id, or the recorded field change. */
  result: number | { id: number; noteId: number }
  message: string
}

export const copyWordConfig = (c: WordCardSettings): WordCardSettings => ({
  ...c,
  tags: [...c.tags],
})
export const copySentenceConfig = (c: SentenceCardSettings): SentenceCardSettings => ({
  ...c,
  tags: [...c.tags],
})

async function upload(store: NoteStore, files: Upload[]) {
  const fields: Record<string, string> = {}
  for (const file of files) {
    const stored = await store.storeMedia(file.filename, file.data)
    if (!stored) throw Error('Anki returned no filename')
    fields[file.field] = file.kind === 'audio' ? `[sound:${stored}]` : `<img src="${stored}">`
  }
  return fields
}

// Sends the write. Losing Anki now leaves the outcome unknown.
async function send<T>(ctx: CommitContext, write: () => Promise<T>): Promise<T> {
  await ctx.beforeWrite()
  ctx.check()
  try {
    return await write()
  } catch (err) {
    if (err instanceof AnkiUnavailable)
      throw new UnknownOutcome('Lost contact with Anki during the write. Check Anki first.', {
        cause: err,
      })
    throw err
  }
}

export async function commitDraft(draft: Draft, ctx: CommitContext): Promise<CommitResult> {
  const current = ctx.current()
  const unchanged =
    draft.kind === 'word'
      ? sameWordConfig(current.word, draft.config)
      : sameSentenceConfig(current.sentence, draft.config)
  if (!unchanged) throw new MiningCancelled('Restore the original mining settings before retrying.')

  const replacing =
    draft.kind === 'word' && draft.mode !== 'append' ? draft.shown?.noteId : undefined
  if (await ctx.duplicate(draft.text, ctx.queued, replacing)) {
    const message = 'Already mined. Confirm on the page to add it again.'
    if (!ctx.confirm) throw new NeedsReview(message)
    if (!ctx.confirm('This sentence is already in Anki. Add it again?'))
      throw new MiningCancelled(message)
  }
  ctx.check()
  return draft.kind === 'sentence' ? commitSentence(draft, ctx) : commitWord(draft, ctx)
}

async function commitSentence(
  draft: Extract<Draft, { kind: 'sentence' }>,
  ctx: CommitContext,
): Promise<CommitResult> {
  const { deck, noteType, tags } = draft.config
  if (!draft.files.length) await ctx.store.ping()
  const fields = { ...draft.fields, ...(await upload(ctx.store, draft.files)) }
  ctx.check()
  const id = await send(ctx, () => ctx.store.addNote(deck, noteType, fields, tags))
  ctx.added({
    noteId: id,
    modelName: noteType,
    tags,
    fields: Object.fromEntries(
      Object.entries(fields).map(([name, value], order) => [name, { value, order }]),
    ),
  })
  return { result: id, message: 'Created sentence card' }
}

async function commitWord(
  draft: Extract<Draft, { kind: 'word' }>,
  ctx: CommitContext,
): Promise<CommitResult> {
  const word = draft.config
  const {
    sentenceField,
    secondaryField,
    audioField,
    imageField,
    frontField,
    noteType,
    deck,
    tags,
  } = word
  let shown = draft.shown
  if (!shown) {
    if (!ctx.confirm) throw new NeedsReview('Confirm the destination before sending.')
    shown = draft.noteId
      ? await ctx.store.getNote(draft.noteId)
      : (ctx.fallbackTarget?.() ?? (await ctx.store.getLastNote(noteType, deck)))
    if (!shown || shown.modelName !== noteType)
      throw new DestinationConflict('Choose a target word card on the page.')
    const name = shown.fields[frontField]?.value || shown.noteId
    if (
      !ctx.confirm(`Send “${draft.text || draft.translation}” to ${name} (note #${shown.noteId})?`)
    )
      throw new MiningCancelled('Confirm the target to send.')
  }
  ctx.check()
  const mode = draft.shown ? draft.mode : defaultExampleMode(shown, word)
  const { index, label } = draft
  const expected = index === null ? undefined : noteExamples(shown, word)[index]
  const media = await upload(ctx.store, draft.files)
  const target = await ctx.store.getNote(shown.noteId)
  ctx.check()
  if (!target || target.modelName !== shown.modelName)
    throw new DestinationConflict('Target card removed or changed in Anki.')
  const before = shown
  if (
    ctx.queued &&
    Object.entries(before.fields).some(([key, field]) => target.fields[key]?.value !== field.value)
  )
    throw new DestinationConflict(
      'Target changed in Anki. Review the card and send again manually.',
    )
  const misaligned = alignmentWarning(target, word)
  if (misaligned) throw new DestinationConflict(misaligned)

  const mediaFor = (field: string) => (field ? (media[field] ?? '') : '')
  const updates: Record<string, string> = {}
  let message: string
  if (mode === 'overwrite') {
    const old = index === null ? undefined : noteExamples(target, word)[index]
    if (index === null) throw new Error('Choose which example to overwrite')
    if (!old) throw new DestinationConflict(`Example #${index + 1} is no longer on the card`)
    if (!sameExample(expected, old))
      throw new DestinationConflict('Example changed in Anki. Review it before overwriting.')
    const sentence = draft.text ? escapeHtml(draft.text) : ''
    // Keep the old example's highlighting where the same text recurs; otherwise highlight
    // it as a newly added example would be.
    const kept = preserveHtmlTags(old.sentence, sentence)
    Object.assign(
      updates,
      overwriteExample(fieldGetter(target), word, index, {
        sentence:
          kept !== sentence || !sentence ? kept : highlightInExample(target, sentence, word),
        translation: draft.translation ? escapeHtml(draft.translation) : '',
        audio: mediaFor(audioField),
        image: mediaFor(imageField),
      }),
    )
    message = `Overwrote example #${index + 1}${label ? ` on “${label}”` : ''}`
  } else if (mode === 'append') {
    Object.assign(
      updates,
      buildAppendUpdates(target, word, {
        sentence: draft.text,
        translation: draft.translation,
        audio: mediaFor(audioField),
        image: mediaFor(imageField),
      }),
    )
    message = `Added example #${noteExamples(target, word).length + 1}${label ? ` to “${label}”` : ''}`
  } else {
    // Keep Yomitan's bold on the looked-up word, or bold the card's front.
    if (sentenceField && draft.text)
      updates[sentenceField] = highlightInExample(target, escapeHtml(draft.text), word)
    if (secondaryField && draft.translation)
      updates[secondaryField] = preserveHtmlTags(
        target.fields[secondaryField]?.value ?? '',
        escapeHtml(draft.translation),
      )
    Object.assign(updates, media)
    message = `Filled${label ? ` “${label}”` : ' the card'} with this sentence`
  }

  if (Object.keys(updates).length === 0) throw new Error('No mapped fields to write.')
  if (mode === 'fill') {
    if (alignmentIssue((field) => updates[field] ?? fieldGetter(target)(field), word))
      throw new DestinationConflict(
        'Filling would misalign existing examples. Choose an example to overwrite instead.',
      )
    if (Object.keys(updates).some((f) => fieldGetter(before)(f) !== fieldGetter(target)(f)))
      throw new DestinationConflict('Card fields changed in Anki. Review them before filling.')
  }

  const change = await send(ctx, () => ctx.store.writeFields(target, updates, message))
  if (!change) throw new Error('No field changes.')
  if (tags.length > 0) {
    // The fields are committed, so a tagging failure must not be reported as a failed
    // send, which would invite a duplicate send.
    try {
      await ctx.store.addTags([target.noteId], tags.join(' '))
    } catch (err) {
      ctx.warn(
        `Card updated, but adding tags failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      )
    }
  }
  return { result: change, message }
}
