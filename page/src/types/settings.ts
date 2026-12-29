export interface MediaSettings {
  audioOffsetStart: number
  audioOffsetEnd: number
  imageFormat: 'webp' | 'jpeg' | 'avif'
  imageCapture: 'midpoint' | 'video' | 'subtitles'
  imageQuality: number
  imageAnimated: boolean
  audioFormat: 'opus' | 'mp3'
  audioQuality: number
  audioFilters: string
  audioNormalize: boolean
  fadeInMs: number
  fadeOutMs: number
  imageSize: string
  imageAdvanced: boolean
  imageAdvancedArgs: string
  imageAdvancedExtension: string
  audioAdvanced: boolean
  audioAdvancedArgs: string
  audioAdvancedExtension: string
}

export interface WordCardSettings {
  /** Deck the target card is looked up in (incl. subdecks); empty = any deck. */
  deck: string
  noteType: string
  frontField: string
  sentenceField: string
  secondaryField: string
  audioField: string
  imageField: string
  /**
   * Field that further examples are appended to (one block per example) when a card that
   * already has one is mined again. Empty = append to the sentence/translation/media
   * fields themselves.
   */
  extraExamplesField: string
  maxCardAgeMinutes: number
  tags: string[]
}

export interface SentenceCardSettings {
  deck: string
  noteType: string
  primaryField: string
  secondaryField: string
  audioField: string
  imageField: string
  metadataField: string
  tags: string[]
}

export interface AnkiSettings {
  word: WordCardSettings
  sentence: SentenceCardSettings
}

export interface ConnectionSettings {
  /** Check GitHub for a newer release (at most once a day). */
  checkForUpdates: boolean
  host: string
  ports: number[]
}

export interface DisplaySettings {
  subtitleFontSize: number
  secondaryFontSize: number
  mediaFilenameRegex: string
  mediaFilenameRegexEnabled: boolean
  sentenceCleanRegex: string
  sentenceCleanRegexEnabled: boolean
  secondaryCleanRegex: string
  secondaryCleanRegexEnabled: boolean
  showSecondaryColumn: boolean
  timelineZoom: number
  primaryColumnFraction: number
}

/** Who gives the AI help. `local` is a llama.cpp server; `chat` is copied and pasted by hand. */
export type AiProvider = 'anthropic' | 'openai' | 'xai' | 'local' | 'chat'

/** Mining all of a video's subtitles at once. Uses the word and sentence note types. */
export interface EpisodeSettings {
  /** Put cards in a deck named after the video, or always in `deck`. */
  deckMode: 'new' | 'existing'
  deck: string
  /** A word is new if no note has it, or if no note in the destination deck does. */
  newMeans: 'any-deck' | 'this-deck'
  /** Show what was found before making cards. Off adds everything straight away. */
  review: boolean
  expressions: boolean
  /** Dialogue audio and screenshots, in the fields mapped for each note type. */
  media: boolean
  /** Have AI pick lines worth studying for their context. */
  ai: boolean
  /** Have AI look for words that were matched wrongly. */
  aiCheck: boolean
  aiProvider: AiProvider
  /** Address of the llama.cpp server. */
  aiLocalUrl: string
  /** Which of the llama.cpp server's models to use. Empty = the one it has loaded. */
  aiLocalModel: string
  /** Sentence note type field for AI explanations. Empty = guess by name. */
  explanationField: string
}

export interface CardStyle {
  accent: string
  fontSize: number
  showExamples: boolean
}
export interface Settings {
  cardStyle: CardStyle
  anki: AnkiSettings
  connection: ConnectionSettings
  media: MediaSettings
  display: DisplaySettings
  episode: EpisodeSettings
}

export type SettingsTab = 'connection' | 'word' | 'sentence' | 'display' | 'media'

/** Example subtitle data laid over the mapped fields of the word-card preview. */
export interface PreviewExample {
  sentence: string
  secondary: string
  imageSrc: string
}
