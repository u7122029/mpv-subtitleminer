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

export interface Settings {
  anki: AnkiSettings
  connection: ConnectionSettings
  media: MediaSettings
  display: DisplaySettings
}
