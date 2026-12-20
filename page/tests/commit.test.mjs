import test from 'node:test'
import assert from 'node:assert/strict'
import {
  commitDraft,
  copyWordConfig,
  DestinationConflict,
  MiningCancelled,
  NeedsReview,
  UnknownOutcome,
} from '../src/services/mining.ts'
import { sameWordConfig } from '../src/utils/wordCard.ts'
import { memoryNoteStore, wordNote } from './fakes/memoryNoteStore.mjs'

const word = {
  deck: '',
  noteType: 'Word',
  frontField: 'Front',
  sentenceField: 'S',
  secondaryField: 'T',
  audioField: 'A',
  imageField: '',
  extraExamplesField: 'More',
  maxCardAgeMinutes: 5,
  tags: ['mined'],
}
const sentence = {
  deck: 'Deck',
  noteType: 'Sentence',
  primaryField: 'Text',
  secondaryField: '',
  audioField: 'Audio',
  imageField: '',
  metadataField: '',
  tags: [],
}
const audio = { kind: 'audio', field: 'A', filename: 'clip.mp3', data: new Blob(['a']) }

function setup(
  fields = { Front: '食べる', S: '<b>食べ</b>たい', T: '', A: '', More: '' },
  config = word,
) {
  const note = wordNote(1, fields)
  const store = memoryNoteStore([note])
  const settings = { word: copyWordConfig(config), sentence: { ...sentence } }
  const events = []
  const ctx = (overrides = {}) => ({
    store,
    current: () => settings,
    duplicate: async () => false,
    added: (n) => events.push(['added', n.noteId]),
    confirm: undefined,
    check: () => {},
    beforeWrite: () => events.push(['beforeWrite']),
    queued: false,
    warn: (message) => events.push(['warn', message]),
    ...overrides,
  })
  const draft = (overrides = {}) => ({
    kind: 'word',
    config: copyWordConfig(config),
    shown: structuredClone(note),
    mode: 'fill',
    index: null,
    label: '食べる',
    text: '食べたい',
    translation: 'want to eat',
    files: [audio],
    ...overrides,
  })
  return { note, store, settings, events, ctx, draft }
}

test('fill writes the mapped fields once and keeps the looked-up word bold', async () => {
  const { store, ctx, draft, events } = setup()
  const { result, message } = await commitDraft(draft(), ctx())
  assert.equal(result.noteId, 1)
  assert.match(message, /Filled “食べる”/)
  const [[, , fields]] = store.writes()
  assert.deepEqual(fields, { S: '<b>食べ</b>たい', T: 'want to eat', A: '[sound:clip.mp3]' })
  assert.deepEqual(store.log.at(-1), ['addTags', [1], 'mined'])
  assert.deepEqual(events, [['beforeWrite']])
})

test('a change to where the write goes stops it before anything is written', async () => {
  const { store, settings, ctx, draft } = setup()
  settings.word.sentenceField = 'Other'
  await assert.rejects(commitDraft(draft(), ctx()), MiningCancelled)
  assert.equal(store.writes().length, 0)
})

test('settings that do not affect the write leave it valid', () => {
  const changed = { ...copyWordConfig(word), maxCardAgeMinutes: 30 }
  assert.ok(sameWordConfig(changed, word))
  assert.ok(!sameWordConfig({ ...word, tags: ['other'] }, word))
  assert.ok(!sameWordConfig({ ...word, deck: 'Other' }, word))
})

test('the page check runs before the write is sent', async () => {
  const { store, ctx, draft } = setup()
  let edited = false
  const check = () => {
    if (edited) throw new MiningCancelled('The target card or mode changed.')
  }
  await assert.rejects(
    commitDraft(draft(), ctx({ check, beforeWrite: () => (edited = true) })),
    MiningCancelled,
  )
  assert.equal(store.writes().length, 0)
})

test('a duplicate needs confirmation, and pauses for review without a page', async () => {
  const { store, ctx, draft } = setup()
  const duplicate = async () => true
  await assert.rejects(commitDraft(draft(), ctx({ duplicate })), NeedsReview)
  await assert.rejects(
    commitDraft(draft(), ctx({ duplicate, confirm: () => false })),
    (err) => err instanceof MiningCancelled && !(err instanceof NeedsReview),
  )
  assert.equal(store.writes().length, 0)
  await commitDraft(draft(), ctx({ duplicate, confirm: () => true }))
  assert.equal(store.writes().length, 1)
})

test('a draft saved without a target needs the page to confirm one', async () => {
  const { store, ctx, draft } = setup()
  await assert.rejects(commitDraft(draft({ shown: null }), ctx()), NeedsReview)
  const asked = []
  const confirm = (message) => asked.push(message) > 0
  await commitDraft(draft({ shown: null }), ctx({ confirm }))
  assert.match(asked[0], /note #1/)
  assert.equal(store.writes().length, 1)
})

test('fields edited in Anki meanwhile are a destination conflict', async () => {
  const { store, ctx, draft } = setup()
  store.notes.get(1).fields.T.value = 'edited in Anki'
  await assert.rejects(commitDraft(draft(), ctx()), DestinationConflict)
  await assert.rejects(
    commitDraft(draft({ mode: 'append' }), ctx({ queued: true })),
    DestinationConflict,
  )
  store.notes.delete(1)
  await assert.rejects(commitDraft(draft(), ctx()), DestinationConflict)
  assert.equal(store.writes().length, 0)
})

test('append adds an example and overwrite refuses a changed example', async () => {
  // Without an extra-examples field, examples share the main fields in aligned slots.
  const { store, ctx, draft } = setup(
    { Front: '食べる', S: '<b>食べ</b>る', T: 'eat', A: '[sound:a.mp3]', More: '' },
    { ...word, extraExamplesField: '' },
  )
  const { message } = await commitDraft(draft({ mode: 'append' }), ctx())
  assert.match(message, /Added example #2/)
  const fields = store.notes.get(1).fields
  assert.match(fields.S.value, /<br><b>食べ<\/b>たい$/)
  assert.match(fields.T.value, /^eat<br>want to eat$/)
  const shown = structuredClone(store.notes.get(1))
  fields.S.value = fields.S.value.replace('たい', 'ます')
  await assert.rejects(
    commitDraft(draft({ mode: 'overwrite', index: 1, shown }), ctx()),
    DestinationConflict,
  )
})

test('losing Anki before the write is plain unavailability, after it the outcome is unknown', async () => {
  const { store, ctx, draft, events } = setup()
  store.unreachable = 'storeMedia'
  await assert.rejects(
    commitDraft(draft(), ctx()),
    (err) => err.constructor.name === 'AnkiUnavailable',
  )
  assert.equal(events.length, 0)
  store.unreachable = null
  store.loseReply = 'writeFields'
  await assert.rejects(commitDraft(draft(), ctx()), UnknownOutcome)
  // The write happened once; the caller queues it for review rather than resending it.
  assert.equal(store.writes().length, 1)
  assert.deepEqual(events, [['beforeWrite']])
})

test('a tagging failure after the write is a warning, not a failed send', async () => {
  const { store, ctx, draft, events } = setup()
  store.addTags = async () => {
    throw new Error('tag error')
  }
  const { result } = await commitDraft(draft(), ctx())
  assert.equal(result.noteId, 1)
  assert.match(events.at(-1)[1], /adding tags failed: tag error/)
})

test('sentence cards upload media, add the note and mark it mined after success', async () => {
  const { store, ctx, events } = setup()
  const draft = {
    kind: 'sentence',
    config: { ...sentence },
    text: 'Hello',
    fields: { Text: 'Hello' },
    files: [{ ...audio, field: 'Audio' }],
  }
  const { result, message } = await commitDraft(draft, ctx())
  assert.equal(message, 'Created sentence card')
  assert.equal(store.notes.get(result).fields.Audio.value, '[sound:clip.mp3]')
  assert.deepEqual(events, [['beforeWrite'], ['added', result]])
  store.loseReply = 'addNote'
  await assert.rejects(commitDraft(draft, ctx()), UnknownOutcome)
  assert.equal(events.filter(([e]) => e === 'added').length, 1)
})
