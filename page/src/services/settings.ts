// Saved settings: defaults, loading with migrations, and persistence in localStorage.
import type { AnkiSettings, Settings, WordCardSettings } from '../types/settings'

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
}

export interface LoadedSettings {
  settings: Settings
  /**
   * Set when stored word settings predate the extra-examples field, so it can be guessed
   * once the note type's fields are known.
   */
  guessExtraExamplesField: boolean
}

/** Parses stored settings over the defaults, migrating older shapes. */
export function parseSettings(stored: string | null): LoadedSettings {
  if (!stored) return { settings: cloneSettings(defaultSettings), guessExtraExamplesField: false }
  // Stored settings may predate the word/sentence split, where the word-card config lived
  // flat on `anki` (noteType, fields, ...).
  type StoredSettings = Omit<Partial<Settings>, 'anki'> & {
    anki?: Partial<Settings['anki']> & Partial<WordCardSettings>
  }
  const parsed = JSON.parse(stored) as StoredSettings
  const legacyWord =
    parsed.anki && !parsed.anki.word && parsed.anki.noteType !== undefined ? parsed.anki : undefined
  return {
    guessExtraExamplesField: !!parsed.anki?.word && !('extraExamplesField' in parsed.anki.word),
    settings: cloneSettings({
      ...defaultSettings,
      ...parsed,
      anki: {
        word: { ...defaultSettings.anki.word, ...(parsed.anki?.word ?? legacyWord ?? {}) },
        sentence: { ...defaultSettings.anki.sentence, ...(parsed.anki?.sentence ?? {}) },
      },
      connection: { ...defaultSettings.connection, ...parsed.connection },
      display: { ...defaultSettings.display, ...(parsed.display ?? {}) },
      media: { ...defaultSettings.media, ...parsed.media },
      cardStyle: { ...defaultSettings.cardStyle, ...parsed.cardStyle },
    }),
  }
}

export function loadSettings(storage: Pick<Storage, 'getItem'> = localStorage): LoadedSettings {
  try {
    return parseSettings(storage.getItem(SETTINGS_STORAGE_KEY))
  } catch (err) {
    console.warn('Failed to load settings', err)
    return { settings: cloneSettings(defaultSettings), guessExtraExamplesField: false }
  }
}

export function storeSettings(
  value: Settings,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  try {
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(value))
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
  }
}

/** Whether word mining can update a card: a note type and at least one field to write. */
export function wordCardReady(word: WordCardSettings): boolean {
  const { noteType, sentenceField, secondaryField, audioField, imageField } = word
  return !!noteType && (!!sentenceField || !!secondaryField || !!audioField || !!imageField)
}
