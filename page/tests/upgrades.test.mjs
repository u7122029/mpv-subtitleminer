// Records saved by earlier and later releases, loaded by this one. The fixtures are copies
// of what those releases wrote; don't regenerate them from the current code.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  defaultSettings,
  loadSettings,
  NEWER_SETTINGS_KEY,
  parseSettings,
  SETTINGS_STORAGE_KEY,
  SETTINGS_VERSION,
  storeSettings,
} from '../src/services/settings.ts'
import { DRAFT_VERSION, NewerDraft, stampDraft, upgradeDraft } from '../src/services/drafts.ts'
import { commitDraft } from '../src/services/mining.ts'
import { memoryNoteStore } from './fakes/memoryNoteStore.mjs'

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

function memoryStorage(entries = {}) {
  const items = new Map(Object.entries(entries))
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  }
}

test('settings saved by v0.10.0 load unchanged and are saved with a version', () => {
  const saved = JSON.parse(fixture('settings-v0.10.0.json'))
  const storage = memoryStorage({ [SETTINGS_STORAGE_KEY]: JSON.stringify(saved) })
  const loaded = loadSettings(storage)
  assert.equal(loaded.version, 0)
  // Episode mining came later, so it starts with its defaults.
  assert.deepEqual(loaded.settings, { ...saved, episode: defaultSettings.episode })
  assert.equal(loaded.guessExtraExamplesField, false)
  assert.equal(loaded.keptNewer, false)
  assert.equal(loaded.restore, undefined)
  storeSettings(loaded.settings, storage)
  const stored = JSON.parse(storage.getItem(SETTINGS_STORAGE_KEY))
  assert.equal(stored.version, SETTINGS_VERSION)
  assert.deepEqual(parseSettings(JSON.stringify(stored)).settings, {
    ...saved,
    episode: defaultSettings.episode,
  })
})

test('values of the wrong type fall back to the defaults', () => {
  const { settings } = parseSettings(
    JSON.stringify({
      version: SETTINGS_VERSION,
      connection: { ports: ['61777'], host: 7 },
      display: { timelineZoom: null, showSecondaryColumn: false },
      media: 'broken',
    }),
  )
  assert.deepEqual(settings.connection, defaultSettings.connection)
  assert.equal(settings.display.timelineZoom, defaultSettings.display.timelineZoom)
  assert.equal(settings.display.showSecondaryColumn, false)
  assert.deepEqual(settings.media, defaultSettings.media)
})

test('settings from a newer version are kept rather than overwritten', () => {
  const newer = fixture('settings-newer.json')
  const storage = memoryStorage({ [SETTINGS_STORAGE_KEY]: newer })
  const loaded = loadSettings(storage)
  assert.equal(loaded.keptNewer, true)
  // What still fits this version is used; the rest falls back to the defaults.
  assert.equal(loaded.settings.anki.word.noteType, 'Kaishi')
  assert.deepEqual(loaded.settings.anki.word.tags, ['mined'])
  assert.equal(loaded.settings.display.subtitleFontSize, 120)
  assert.equal(loaded.settings.display.timelineZoom, defaultSettings.display.timelineZoom)
  assert.deepEqual(loaded.settings.connection.ports, defaultSettings.connection.ports)
  storeSettings(loaded.settings, storage)
  assert.equal(storage.getItem(NEWER_SETTINGS_KEY), newer)
  // Loading again in this version keeps the copy.
  assert.equal(loadSettings(storage).restore, undefined)
  assert.equal(storage.getItem(NEWER_SETTINGS_KEY), newer)
})

test('the newer version offers to restore its settings after a downgrade', () => {
  const newer = JSON.stringify({ version: 3, display: { timelineZoom: 200 } })
  const older = JSON.stringify({ version: 2, display: { timelineZoom: 90 } })
  const storage = memoryStorage({ [SETTINGS_STORAGE_KEY]: older, [NEWER_SETTINGS_KEY]: newer })
  // As loaded by version 3.
  const loaded = loadSettings(storage, 3)
  assert.equal(loaded.settings.display.timelineZoom, 90)
  assert.equal(loaded.restore().display.timelineZoom, 200)
  assert.equal(storage.getItem(NEWER_SETTINGS_KEY), null)

  // A copy no newer than the current record is stale and dropped without asking.
  const current = memoryStorage({ [SETTINGS_STORAGE_KEY]: newer, [NEWER_SETTINGS_KEY]: older })
  assert.equal(loadSettings(current, 3).restore, undefined)
  assert.equal(current.getItem(NEWER_SETTINGS_KEY), null)
})

test('unreadable settings load the defaults', () => {
  for (const raw of ['{', '[]', '"text"']) {
    const loaded = loadSettings(memoryStorage({ [SETTINGS_STORAGE_KEY]: raw }))
    assert.deepEqual(loaded.settings, defaultSettings, raw)
  }
})

test('drafts saved by v0.10.0 still replay', async () => {
  const word = JSON.parse(fixture('draft-v0.10.0-word.json'))
  const sentence = JSON.parse(fixture('draft-v0.10.0-sentence.json'))
  const store = memoryNoteStore([structuredClone(word.shown)])
  const ctx = {
    store,
    current: () => ({ word: word.config, sentence: sentence.config }),
    duplicate: async () => false,
    added: () => {},
    check: () => {},
    beforeWrite: () => {},
    queued: true,
    warn: () => {},
  }
  const upgradedWord = upgradeDraft(word)
  assert.equal('version' in upgradedWord, false)
  const filled = await commitDraft(upgradedWord, ctx)
  assert.equal(store.notes.get(filled.result.noteId).fields.S.value, '食べたい。')
  assert.equal(store.notes.get(filled.result.noteId).fields.T.value, 'I want to eat.')
  const added = await commitDraft(upgradeDraft(sentence), ctx)
  assert.equal(store.notes.get(added.result).fields.Text.value, '食べたい。')
})

test('drafts carry their version and newer ones wait for review', () => {
  const word = JSON.parse(fixture('draft-v0.10.0-word.json'))
  const stamped = stampDraft(word)
  assert.equal(stamped.version, DRAFT_VERSION)
  assert.deepEqual(upgradeDraft(stamped), word)
  assert.throws(() => upgradeDraft({ ...word, version: DRAFT_VERSION + 1 }), NewerDraft)
  assert.throws(() => upgradeDraft({ ...word, kind: 'kanji' }), /Unrecognised/)
  // Missing config fields are filled in, so the draft still compares with the settings.
  const { extraExamplesField: _, ...older } = word.config
  assert.equal(upgradeDraft({ ...word, config: older }).config.extraExamplesField, '')
})
