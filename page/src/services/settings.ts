// Saved settings: defaults, versioned loading with migrations, and persistence in
// localStorage.
import type { AnkiSettings, Settings, WordCardSettings } from '../types/settings'
import { isJsonObject, type JsonObject, type JsonValue } from '../types/json.ts'

export const DEFAULT_PORTS = [61777, 61778, 61779, 61780, 61781]
export const SETTINGS_STORAGE_KEY = 'mpv_subtitle_tool_settings'

export const defaultSettings: Settings = {
  cardStyle: { accent: '', fontSize: 20, showExamples: true },
  anki: {
    word: {
      deck: '',
      noteType: '',
      frontField: '',
      sentenceField: '',
      secondaryField: '',
      audioField: '',
      imageField: '',
      extraExamplesField: '',
      maxCardAgeMinutes: 5,
      tags: ['mpv-subtitleminer'],
    },
    sentence: {
      deck: '',
      noteType: '',
      primaryField: '',
      secondaryField: '',
      audioField: '',
      imageField: '',
      metadataField: '',
      tags: ['mpv-subtitleminer'],
    },
  },
  connection: { host: '127.0.0.1', ports: [...DEFAULT_PORTS], checkForUpdates: true },
  display: {
    subtitleFontSize: 110,
    secondaryFontSize: 95,
    mediaFilenameRegex: '^\\[.*?\\]\\s*|\\s*S\\d+E\\d+.*$',
    mediaFilenameRegexEnabled: true,
    sentenceCleanRegex: '\\(.*?\\)',
    sentenceCleanRegexEnabled: false,
    secondaryCleanRegex: '\\(.*?\\)',
    secondaryCleanRegexEnabled: false,
    showSecondaryColumn: true,
    timelineZoom: 80,
    primaryColumnFraction: 0.5,
  },
  media: {
    audioOffsetStart: 0.25,
    audioOffsetEnd: 0.25,
    imageFormat: 'jpeg',
    imageCapture: 'midpoint',
    imageQuality: 5,
    imageAnimated: false,
    audioFormat: 'mp3',
    audioQuality: 128,
    audioFilters: '',
    audioNormalize: false,
    fadeInMs: 5,
    fadeOutMs: 0,
    imageSize: '640:-2',
    imageAdvanced: false,
    imageAdvancedArgs: '',
    imageAdvancedExtension: '',
    audioAdvanced: false,
    audioAdvancedArgs: '',
    audioAdvancedExtension: '',
  },
  episode: {
    deckMode: 'new',
    deck: '',
    newMeans: 'any-deck',
    review: true,
    expressions: true,
    media: true,
    ai: false,
    aiCheck: false,
    aiProvider: 'chat',
    aiLocalUrl: 'http://127.0.0.1:9931',
    aiLocalModel: '',
    explanationField: '',
  },
}

/**
 * The shape of the saved settings record. Bump it when a release changes that shape, and
 * add the step that upgrades the previous version to `migrations`.
 */
export const SETTINGS_VERSION = 1
/** A record written by a newer release, kept so that release can restore it. */
export const NEWER_SETTINGS_KEY = `${SETTINGS_STORAGE_KEY}.newer`

export interface LoadedSettings {
  settings: Settings
  /** The version of the stored record: 0 before records were versioned (v0.10.0). */
  version: number
  /**
   * Set when stored word settings predate the extra-examples field, so it can be guessed
   * once the note type's fields are known.
   */
  guessExtraExamplesField: boolean
}

const object = (value: JsonValue | undefined): JsonObject | undefined =>
  value !== undefined && isJsonObject(value) ? value : undefined

// migrations[n] upgrades a version n record to version n + 1.
const migrations: ((record: JsonObject) => JsonObject)[] = [
  // 0 → 1: records gained a version. Before the word/sentence split, the word card config
  // lived flat on `anki` (noteType, fields, ...).
  (record) => {
    const anki = object(record.anki)
    if (!anki || anki.word || anki.noteType === undefined) return record
    return { ...record, anki: { word: anki, sentence: anki.sentence ?? {} } }
  },
]

type Field = string | number | boolean | string[] | number[]

// A stored value replaces a default only if it has the same type, so a record from another
// version can't put a value of the wrong type into the page.
function fits(fallback: Field, value: JsonValue): boolean {
  if (!Array.isArray(fallback)) return typeof value === typeof fallback
  const item = typeof fallback[0]
  return Array.isArray(value) && value.every((v) => fallback.length === 0 || typeof v === item)
}

function section<T extends { [K in keyof T]: Field }>(
  defaults: T,
  stored: JsonValue | undefined,
): T {
  const result = { ...defaults }
  const values = object(stored)
  if (!values) return result
  for (const key of Object.keys(defaults) as (keyof T & string)[]) {
    const value = values[key]
    if (value !== undefined && fits(defaults[key], value)) result[key] = value as T[typeof key]
  }
  return result
}

/**
 * Parses stored settings over the defaults, upgrading older records. A record from a newer
 * release is read as far as its fields still match this release's.
 */
export function parseSettings(
  stored: string | null,
  current: number = SETTINGS_VERSION,
): LoadedSettings {
  if (!stored)
    return {
      settings: cloneSettings(defaultSettings),
      version: current,
      guessExtraExamplesField: false,
    }
  const parsed = JSON.parse(stored) as JsonValue
  if (!isJsonObject(parsed)) throw Error('Saved settings are not an object')
  const version = typeof parsed.version === 'number' ? parsed.version : 0
  const word = object(object(parsed.anki)?.word)
  let record = parsed
  for (let v = version; v < current; v++) record = migrations[v]?.(record) ?? record
  const anki = object(record.anki) ?? {}
  return {
    version,
    guessExtraExamplesField: version === 0 && !!word && !('extraExamplesField' in word),
    settings: cloneSettings({
      anki: {
        word: section(defaultSettings.anki.word, anki.word),
        sentence: section(defaultSettings.anki.sentence, anki.sentence),
      },
      connection: section(defaultSettings.connection, record.connection),
      display: section(defaultSettings.display, record.display),
      media: section(defaultSettings.media, record.media),
      cardStyle: section(defaultSettings.cardStyle, record.cardStyle),
      episode: section(defaultSettings.episode, record.episode),
    }),
  }
}

export interface Loaded extends LoadedSettings {
  /** A record from a newer release was found and kept under `NEWER_SETTINGS_KEY`. */
  keptNewer: boolean
  /**
   * Settings this release kept from a newer one, saved after a downgrade and now readable.
   * Restoring them replaces the current settings.
   */
  restore?: () => Settings
}

export function loadSettings(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage,
  current: number = SETTINGS_VERSION,
): Loaded {
  let loaded: LoadedSettings
  let raw: string | null
  try {
    raw = storage.getItem(SETTINGS_STORAGE_KEY)
    loaded = parseSettings(raw, current)
  } catch (err) {
    console.warn('Failed to load settings', err)
    return { ...parseSettings(null, current), keptNewer: false }
  }
  let keptNewer = false
  try {
    // Saving would overwrite the newer record's extra fields, so keep a copy first.
    if (raw && loaded.version > current) {
      storage.setItem(NEWER_SETTINGS_KEY, raw)
      keptNewer = true
    }
    const kept = keptNewer ? null : storage.getItem(NEWER_SETTINGS_KEY)
    const backup = kept ? parseSettings(kept, current) : null
    if (backup && backup.version <= loaded.version) storage.removeItem(NEWER_SETTINGS_KEY)
    else if (backup && backup.version <= current)
      return {
        ...loaded,
        keptNewer,
        restore: () => {
          storage.removeItem(NEWER_SETTINGS_KEY)
          return backup.settings
        },
      }
  } catch (err) {
    console.warn('Failed to keep settings from a newer version', err)
  }
  return { ...loaded, keptNewer }
}

export function storeSettings(
  value: Settings,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  try {
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ version: SETTINGS_VERSION, ...value }))
  } catch (err) {
    console.warn('Failed to save settings', err)
  }
}

// Deep copies, so editing a form never mutates saved settings by reference.
export function cloneAnki(a: AnkiSettings): AnkiSettings {
  return {
    word: { ...a.word, tags: [...a.word.tags] },
    sentence: { ...a.sentence, tags: [...a.sentence.tags] },
  }
}

export function cloneSettings(s: Settings): Settings {
  return {
    anki: cloneAnki(s.anki),
    connection: { ...s.connection, ports: [...s.connection.ports] },
    media: { ...s.media },
    cardStyle: { ...s.cardStyle },
    display: { ...s.display },
    episode: { ...s.episode },
  }
}

/** Whether word mining can update a card: a note type and at least one field to write. */
export function wordCardReady(word: WordCardSettings): boolean {
  const { noteType, sentenceField, secondaryField, audioField, imageField } = word
  return !!noteType && (!!sentenceField || !!secondaryField || !!audioField || !!imageField)
}
