<script setup lang="ts">
  import FieldSelect from './components/FieldSelect.vue'
  import MediaConfiguration from './components/MediaConfiguration.vue'
  import NotePreview from './components/NotePreview.vue'
  import YomitanFieldGuide from './components/YomitanFieldGuide.vue'
  import TargetCardPicker from './components/TargetCardPicker.vue'
  import CardExamples from './components/CardExamples.vue'
  import TimelinePlayhead from './components/TimelinePlayhead.vue'
  import SetupChecklist from './components/SetupChecklist.vue'
  import NoteTypeSuggestion from './components/NoteTypeSuggestion.vue'
  import NowPlaying from './components/NowPlaying.vue'
  import type { LoadedTrack, ServerInfo } from './types/server'
  import type { PickedCard } from './types/anki'
  import {
    computed,
    nextTick,
    onBeforeUnmount,
    onMounted,
    reactive,
    ref,
    watch,
    type Ref,
  } from 'vue'
  import { useToast } from './composables/useToast'
  import { useOfflineQueue, type Upload, type Draft } from './composables/useOfflineQueue'
  import { useMined } from './composables/useMined'
  import { useMining } from './composables/useMining'
  import { useWebSocket } from './composables/useWebSocket'
  import { usePageVisible } from './composables/usePageVisible'
  import { useMediaRequests } from './composables/useMediaRequests'
  import * as anki from './services/ankiConnect'
  import {
    NOTE_TYPE_DOCS,
    type InstalledStyle,
    STYLE_VERSION,
    SUBMINER_NOTE_TYPES,
    getInstalledStyleVersions,
    installSubminerNoteTypes,
  } from './services/noteTypes'
  import {
    compareVersions,
    fetchLatestRelease,
    type LatestRelease,
    type UpdatePhase,
  } from './services/updates'
  import { isJsonObject, type JsonObject, type JsonValue } from './types/json'
  import type {
    AnkiSettings,
    ConnectionSettings,
    DisplaySettings,
    MediaSettings,
    Settings,
    WordCardSettings,
  } from './types/settings'
  import { preserveHtmlTags } from './utils/htmlUtils'
  import {
    deleteExample,
    alignmentIssue,
    appendExample,
    overwriteExample,
    readExamples,
  } from './utils/cardExamples'
  import { suggestYomitanMarker } from './utils/yomitanMarkers'
  import { formatAge, formatTimestamp } from './utils/time'
  import { connectionPorts, pickActivePort, servingPort } from './utils/ports'
  import { MediaCache } from './utils/mediaCache'

  const DEFAULT_PORTS = [61777, 61778, 61779, 61780, 61781]

  const { toasts, toast, toastIcons, dismissToast } = useToast()

  const STORAGE_KEY = 'mpv_subtitle_tool_settings'
  const defaultSettings: Settings = {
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

  // Set when stored word settings predate the extra-examples field, so it can be
  // auto-detected once the note type's fields are known (see loadModels).
  let guessExtraExamplesField = false

  function loadSettings(): Settings {
    try {
      const stored = localStorage.getItem(STORAGE_KEY)
      if (stored) {
        // Stored settings may predate the word/sentence split, where the
        // word-card config lived flat on `anki` (noteType, fields, ...).
        type StoredSettings = Omit<Partial<Settings>, 'anki'> & {
          anki?: Partial<Settings['anki']> & Partial<WordCardSettings>
        }
        const parsed = JSON.parse(stored) as StoredSettings
        guessExtraExamplesField = !!parsed.anki?.word && !('extraExamplesField' in parsed.anki.word)
        // One-time migration of the pre-split flat shape into `word`.
        const legacyWord =
          parsed.anki && !parsed.anki.word && parsed.anki.noteType !== undefined
            ? parsed.anki
            : undefined
        return {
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
        }
      }
    } catch (err) {
      console.warn('Failed to load settings', err)
    }
    return { ...defaultSettings }
  }

  const settings = ref<Settings>(loadSettings())

  watch(
    settings,
    (value) => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
      } catch (err) {
        console.warn('Failed to save settings', err)
      }
    },
    { deep: true },
  )

  // Deep-copy so editing the local form doesn't mutate saved settings by reference.
  function cloneAnki(a: AnkiSettings): AnkiSettings {
    return {
      word: { ...a.word, tags: [...a.word.tags] },
      sentence: { ...a.sentence, tags: [...a.sentence.tags] },
    }
  }

  const ankiConfigured = computed(() => {
    const { noteType, sentenceField, secondaryField, audioField, imageField } =
      settings.value.anki.word
    return !!noteType && (!!sentenceField || !!secondaryField || !!audioField || !!imageField)
  })

  const sentenceConfigured = computed(() => {
    const { deck, noteType, primaryField } = settings.value.anki.sentence
    return !!deck && !!noteType && !!primaryField
  })

  const showSettings = ref(false)

  // Settings page sections, shown one at a time from the left navigation.
  type SettingsTab = 'connection' | 'word' | 'sentence' | 'display' | 'media'
  const settingsTabs: { id: SettingsTab; label: string }[] = [
    { id: 'connection', label: 'Connection' },
    { id: 'word', label: 'Word mining' },
    { id: 'sentence', label: 'Sentence mining' },
    { id: 'display', label: 'Display & text' },
    { id: 'media', label: 'Media' },
  ]
  const settingsTab = ref<SettingsTab>('connection')
  const settingsScrollEl = ref<HTMLElement | null>(null)
  function selectSettingsTab(tab: SettingsTab) {
    settingsTab.value = tab
    settingsScrollEl.value?.scrollTo({ top: 0 })
  }
  function openSettings(tab?: SettingsTab) {
    if (tab) settingsTab.value = tab
    showSettings.value = true
  }

  // The settings page covers the whole window, so Escape closes it (like Cancel).
  function onSettingsKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.defaultPrevented) cancelSettings()
  }
  watch(showSettings, (open) => {
    if (open) window.addEventListener('keydown', onSettingsKeydown)
    else window.removeEventListener('keydown', onSettingsKeydown)
  })
  onBeforeUnmount(() => window.removeEventListener('keydown', onSettingsKeydown))
  type ConnectionStatus = 'untested' | 'testing' | 'connected' | 'error'
  const connectionStatus = ref<ConnectionStatus>('untested')
  const ankiVersion = ref<number | null>(null)
  const connectionError = ref<string | null>(null)
  const modelsWithFields = ref<Record<string, string[]>>({})
  const deckNamesList = ref<string[]>([])
  const loadingModels = ref(false)
  const modelsError = ref<string | null>(null)
  const localSettings = ref<AnkiSettings>(cloneAnki(settings.value.anki))
  const localConnection = ref<ConnectionSettings>({ ...settings.value.connection })
  const localMedia = ref<MediaSettings>({ ...settings.value.media })
  const localStyle = ref({ ...settings.value.cardStyle })
  const localDisplay = ref<DisplaySettings>({ ...settings.value.display })
  const localPortInput = ref('')
  // Raw tag-field text, kept as typed (like localPortInput) so re-rendering the
  // parsed tag list never rewrites the input and jumps the cursor.
  const wordTagsInput = ref('')
  const sentenceTagsInput = ref('')

  const modelNames = computed(() => Object.keys(modelsWithFields.value).sort())
  const fieldsFor = (noteType: string): string[] =>
    noteType ? (modelsWithFields.value[noteType] ?? []) : []
  const settingsValid = computed(() => {
    const { noteType, sentenceField, secondaryField, audioField, imageField } =
      localSettings.value.word
    // Allow saving if Anki is not configured
    if (!noteType) return true
    return !!sentenceField || !!secondaryField || !!audioField || !!imageField
  })

  watch(showSettings, (isOpen) => {
    if (isOpen) {
      localSettings.value = cloneAnki(settings.value.anki)
      localConnection.value = { ...settings.value.connection }
      localMedia.value = { ...settings.value.media }
      localStyle.value = { ...settings.value.cardStyle }
      localDisplay.value = { ...settings.value.display }
      localPortInput.value = localConnection.value.ports.join(', ')
      wordTagsInput.value = localSettings.value.word.tags.join(' ')
      sentenceTagsInput.value = localSettings.value.sentence.tags.join(' ')
      if (connectionStatus.value === 'untested') {
        void testConnection()
      }
    }
  })

  async function testConnection() {
    connectionStatus.value = 'testing'
    connectionError.value = null

    try {
      ankiVersion.value = await anki.getVersion()
      connectionStatus.value = 'connected'
      await loadModels()
    } catch (err) {
      connectionStatus.value = 'error'
      connectionError.value = err instanceof Error ? err.message : 'Unknown error'
    }
  }

  // Check Anki once on startup too (not only when Settings opens), so note types, decks
  // and the one-time settings migration below are ready before the first card is mined.
  onMounted(() => void testConnection())

  // ── Setup checklist, update notice and bundled note types ──────────────────────────────
  const PAGE_VERSION = __APP_VERSION__
  // Reported by the server on connect (latest wins if several mpv instances are connected).
  function newSource() {
    return reactive({
      session: '',
      path: null as string | null,
      info: null as ServerInfo | null,
      primary: null as LoadedTrack | null,
      secondary: null as LoadedTrack | null,
      tracksKnown: false,
      paused: null as boolean | null,
      messages: [] as SubtitleMessage[],
      // Newest subtitle id received in this server session, including rows since cleared
      // or dropped from the window. A reconnect asks only for lines after it.
      lastId: 0,
      selected: new Set<string>(),
      secondarySelected: new Set<string>(),
    })
  }
  const sources = new Map<number, ReturnType<typeof newSource>>()
  function sourceFor(port: number) {
    let source = sources.get(port)
    if (!source) {
      source = newSource()
      sources.set(port, source)
    }
    return source
  }
  const activePort = ref<number>()
  // Set when the user picks an instance from the menu, so a reconnect of the page's own
  // server doesn't take the controls away from it (see pickActivePort).
  let activePortPinned = false
  const active = computed(() => sourceFor(activePort.value ?? 0))
  const serverInfo = computed(() => active.value.info)

  const latestRelease = ref<LatestRelease | null>(null)
  const updateError = ref<string | null>(null)
  const checkingUpdates = ref(false)
  // The older of the page and the server: an update installs both.
  const installedVersion = computed(() => {
    const server = serverInfo.value?.version
    return server && /^\d/.test(server) && compareVersions(server, PAGE_VERSION) < 0
      ? server
      : PAGE_VERSION
  })
  const updateAvailable = computed(
    () =>
      !!latestRelease.value &&
      compareVersions(latestRelease.value.version, installedVersion.value) > 0,
  )

  async function checkForUpdates(force = false) {
    if (!settings.value.connection.checkForUpdates || checkingUpdates.value) return
    checkingUpdates.value = true
    updateError.value = null
    try {
      latestRelease.value = await fetchLatestRelease(force)
    } catch (err) {
      updateError.value = err instanceof Error ? err.message : String(err)
    } finally {
      checkingUpdates.value = false
    }
  }
  onMounted(() => void checkForUpdates())

  // ── One-click update: the server runs the release's installer, then the mpv script
  // restarts it; once the new server is back, a page it serves reloads itself.
  const updatePhase = ref<UpdatePhase>('idle')
  const updateMessage = ref<string | null>(null)
  let updateTarget: string | null = null
  let updatePort: number | undefined
  let restartTimer: ReturnType<typeof setTimeout> | undefined
  const RESTART_WAIT_MS = 20000
  const updating = computed(
    () => updatePhase.value === 'running' || updatePhase.value === 'restarting',
  )

  function updateNow() {
    const release = latestRelease.value
    const port = activePort.value
    if (!release || port === undefined || !serverInfo.value?.canUpdate || updating.value) return
    updateTarget = release.version
    updatePort = port
    updatePhase.value = 'running'
    updateMessage.value = null
    if (!ws.send({ request: 'update', version: release.version }, port)) {
      updatePhase.value = 'error'
      updateMessage.value = 'Not connected to the server'
    }
  }

  function onUpdateStatus(state: string, version: string | null, message: string | null) {
    if (version) updateTarget = version
    if (state === 'running') {
      updatePhase.value = 'running'
      updateMessage.value = null
    } else if (state === 'installed') {
      updatePhase.value = 'restarting'
      clearTimeout(restartTimer)
      restartTimer = setTimeout(() => {
        if (updatePhase.value === 'restarting') updatePhase.value = 'restart-mpv'
      }, RESTART_WAIT_MS)
    } else if (state === 'error') {
      updatePhase.value = 'error'
      updateMessage.value = message ?? 'Unknown error'
      toast.error(`Update failed: ${updateMessage.value}`)
    }
  }

  // Called with each server_info: the restarted server reports the new version.
  function onServerVersion(version: string) {
    if (updatePhase.value !== 'restarting' && updatePhase.value !== 'restart-mpv') return
    if (version !== updateTarget) return
    clearTimeout(restartTimer)
    updatePhase.value = 'idle'
    const servedByServer =
      location.protocol === 'http:' &&
      location.hostname === '127.0.0.1' &&
      ws.connectedPorts.value.includes(Number(location.port))
    if (servedByServer) {
      toast.success(`Updated to v${version}. Reloading the page…`)
      setTimeout(() => location.reload(), 800)
    } else {
      toast.success(
        `Updated to v${version}. Open the page from mpv (Ctrl+o) to get the new page as well.`,
      )
    }
  }
  watch(
    () => settings.value.connection.checkForUpdates,
    (on) => {
      if (on) void checkForUpdates()
      else latestRelease.value = null
    },
  )

  const installingNoteTypes = ref(false)
  async function installNoteTypes() {
    if (writing.value) return
    installingNoteTypes.value = true
    try {
      const done = await installSubminerNoteTypes({ ...localStyle.value })
      if (done.length) {
        settings.value.cardStyle = { ...localStyle.value }
        toast.success(done.join('. '))
      } else toast.info('Installation cancelled. No changes made.')
    } catch (err) {
      toast.error(
        `Couldn't install the note types: ${err instanceof Error ? err.message : String(err)}`,
      )
    } finally {
      await loadModels()
      installingNoteTypes.value = false
    }
  }

  const installedStyleVersions = ref<Record<string, InstalledStyle>>({})
  async function loadStyleVersions() {
    const names = SUBMINER_NOTE_TYPES.filter((name) => name in modelsWithFields.value)
    installedStyleVersions.value = await getInstalledStyleVersions(names)
  }

  async function loadModels() {
    if (loadingModels.value) return

    loadingModels.value = true
    modelsError.value = null

    try {
      const [models, decks] = await Promise.all([anki.getModelsWithFields(), anki.deckNames()])
      modelsWithFields.value = models
      deckNamesList.value = [...decks].sort()
      await loadStyleVersions()

      // One-time: fill in the extra-examples field for settings saved before it existed.
      const word = settings.value.anki.word
      if (guessExtraExamplesField && word.noteType) {
        guessExtraExamplesField = false
        const guess = guessField(fieldsFor(word.noteType), wordFieldGuesses.extraExamplesField)
        if (guess) {
          settings.value.anki.word.extraExamplesField = guess
          if (localSettings.value.word.noteType === word.noteType) {
            onCardChange('word', 'extraExamplesField', guess)
          }
        }
      }
    } catch (err) {
      modelsError.value = err instanceof Error ? err.message : 'Failed to load models'
    } finally {
      loadingModels.value = false
    }
  }

  // Split a free-text tag input into Anki's space-separated tag list.
  function parseTags(value: string): string[] {
    return value.split(/\s+/).filter(Boolean)
  }

  // Anki-field pickers per card section, rendered via FieldSelect. The rows
  // also drive the field reset on note-type change so the two can't drift.
  // Word rows update an existing note ("Don't update"); sentence rows fill a
  // brand-new note ("Don't set").
  type CardSection = 'word' | 'sentence'
  type FieldRow<K> = { key: K; label: string; emptyLabel: string; hint?: string }

  const wordFieldRows: FieldRow<
    | 'frontField'
    | 'sentenceField'
    | 'secondaryField'
    | 'audioField'
    | 'imageField'
    | 'extraExamplesField'
  >[] = [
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

  const sentenceFieldRows: FieldRow<
    'primaryField' | 'secondaryField' | 'audioField' | 'imageField' | 'metadataField'
  >[] = [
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

  function onCardChange<S extends CardSection, K extends keyof AnkiSettings[S]>(
    section: S,
    field: K,
    value: AnkiSettings[S][K],
  ) {
    localSettings.value = {
      ...localSettings.value,
      [section]: { ...localSettings.value[section], [field]: value },
    }
  }

  const cardTagsInput: Record<CardSection, Ref<string>> = {
    word: wordTagsInput,
    sentence: sentenceTagsInput,
  }

  function updateCardTags(section: CardSection, raw: string) {
    cardTagsInput[section].value = raw
    onCardChange(section, 'tags', parseTags(raw))
  }

  // Field names auto-selected when a note type is picked, in priority order. Matching
  // ignores case, spaces, "_" and "-". The first names match anki/README.md's note types.
  const wordFieldGuesses: Record<(typeof wordFieldRows)[number]['key'], string[]> = {
    frontField: ['Expression', 'Word', 'Vocab', 'Term', 'Front'],
    sentenceField: ['Sentence', 'Example'],
    secondaryField: ['SentenceTranslation', 'SentenceMeaning', 'SentenceEnglish', 'Translation'],
    audioField: ['SentenceAudio'],
    imageField: ['Picture', 'Image', 'Screenshot'],
    extraExamplesField: ['MoreExamples', 'ExtraExamples', 'MoreSentences', 'Examples'],
  }
  const sentenceFieldGuesses: Record<(typeof sentenceFieldRows)[number]['key'], string[]> = {
    primaryField: ['Sentence', 'Front', 'Text', 'Expression'],
    secondaryField: ['Translation', 'SentenceTranslation', 'Meaning', 'Back'],
    audioField: ['Audio', 'SentenceAudio', 'Sound'],
    imageField: ['Picture', 'Image', 'Screenshot'],
    metadataField: ['Source', 'Metadata'],
  }

  const normalizeFieldName = (name: string) => name.toLowerCase().replace(/[\s_-]/g, '')

  function guessField(fields: string[], candidates: string[]): string {
    for (const candidate of candidates) {
      const match = fields.find((f) => normalizeFieldName(f) === normalizeFieldName(candidate))
      if (match) return match
    }
    return ''
  }

  function onCardModelChange(section: CardSection, value: string) {
    onCardChange(section, 'noteType', value)
    const fields = fieldsFor(value)
    if (section === 'word') {
      for (const row of wordFieldRows) {
        onCardChange('word', row.key, guessField(fields, wordFieldGuesses[row.key]))
      }
    } else {
      for (const row of sentenceFieldRows) {
        onCardChange('sentence', row.key, guessField(fields, sentenceFieldGuesses[row.key]))
      }
    }
  }

  // Re-run the guesses for the current note type (button next to the field pickers).
  function autoMapFields(section: CardSection) {
    onCardModelChange(section, localSettings.value[section].noteType)
  }

  function saveSettings() {
    const mediaSettingsChanged =
      JSON.stringify(localMedia.value) !== JSON.stringify(settings.value.media)

    if (localMedia.value.imageAdvanced) {
      if (!localMedia.value.imageAdvancedExtension) {
        localMedia.value.imageAnimated = false
      }
    } else if (localMedia.value.imageFormat !== 'avif' && localMedia.value.imageFormat !== 'webp') {
      localMedia.value.imageAnimated = false
    }

    settings.value.anki = cloneAnki(localSettings.value)
    settings.value.connection = { ...localConnection.value }
    settings.value.media = { ...localMedia.value }
    settings.value.cardStyle = { ...localStyle.value }
    settings.value.display = { ...localDisplay.value }

    if (mediaSettingsChanged) {
      mediaRequests.cancel('media settings changed')
      mediaCache.clear()
      for (const source of sources.values())
        for (const msg of source.messages) {
          msg.audio = undefined
          msg.thumbnail = undefined
        }
    }

    showSettings.value = false
    toast.success('Settings saved')
  }

  function cancelSettings() {
    showSettings.value = false
  }

  type SubtitleTrack = 'primary' | 'secondary'

  interface EncodedMedia {
    data: Blob
    extension: string
    url?: string
  }
  interface SubtitleMessage {
    session: string
    id: number
    subtitle: string
    track: SubtitleTrack
    time_pos: number
    sub_start: number
    sub_end: number
    // ASS Style field; mpv reports SRT lines as "Default". Empty for non-ASS tracks.
    style: string
    // ASS Name/Actor field; empty when unset or for non-ASS tracks.
    name: string
    thumbnail?: EncodedMedia
    audio?: EncodedMedia
    sourcePort: number
    uid: string
  }

  const messages = computed(() => active.value.messages)
  const mainRef = ref<HTMLElement | null>(null)
  const mediaRequests = useMediaRequests((payload, port) => ws.send(payload, port))
  const { loadingMedia } = mediaRequests

  // Equivalent payload budget to the old 48 million base64 characters.
  const MEDIA_CACHE_BYTES = 36_000_000
  type MediaKind = 'audio' | 'thumbnail'
  interface CachedMedia {
    data: Blob
    media: EncodedMedia
    line?: { msg: SubtitleMessage; type: MediaKind }
  }
  const mediaCache = new MediaCache<CachedMedia>(MEDIA_CACHE_BYTES, (_key, entry) => {
    if (entry.media.url) URL.revokeObjectURL(entry.media.url)
    const line = entry.line
    if (line && line.msg[line.type]?.data === entry.media.data) line.msg[line.type] = undefined
  })
  // Keys are `kind|line uid|end line id|settings`.
  const cachedLineUid = (key: string) => key.split('|')[1] ?? ''
  const forgetLineMedia = (uid: string) => mediaCache.deleteWhere((k) => cachedLineUid(k) === uid)
  // Floating screenshot preview: anchored to the hovered block's screenshot button. Rendered
  // via Teleport so it isn't clipped by the block's overflow. Shows once the thumbnail loads.
  const thumbHover = ref<{ uid: string; top: number; left: number } | null>(null)
  // Two independent selections, one per column. `selectedMessages` (primary) drives the
  // existing Anki/media flow; `selectedSecondary` is display/selection only for now.
  const selectedMessages = computed({
    get: () => active.value.selected,
    set: (s: Set<string>) => {
      active.value.selected = s
    },
  })
  const selectedSecondary = computed({
    get: () => active.value.secondarySelected,
    set: (s: Set<string>) => {
      active.value.secondarySelected = s
    },
  })

  // ── ASS style/name display filter ────────────────────────────────────────────────────
  // Purely a UI display filter: hide subtitle lines by their ASS Style or Name, per track,
  // without ever touching mpv. A line is shown only if BOTH its style and its name are
  // enabled (AND semantics). Hidden lines drop out of `visibleMessages`, so the timeline
  // axis, gap markers and overlap columns all recompute around what's left.
  //  State persists across refreshes (localStorage).
  type FilterAxis = 'style' | 'name'
  // Persisted across refreshes (separate from the Anki/display settings blob so it can be
  // cleared independently). Sets aren't JSON-serializable, so we store/restore them as arrays.
  const FILTERS_STORAGE_KEY = 'mpv_subtitle_tool_hidden_filters'
  type HiddenFiltersSnapshot = Record<SubtitleTrack, Record<FilterAxis, string[]>>
  function loadHiddenFilters(): Record<SubtitleTrack, Record<FilterAxis, Set<string>>> {
    const empty = () => ({
      primary: { style: new Set<string>(), name: new Set<string>() },
      secondary: { style: new Set<string>(), name: new Set<string>() },
    })
    try {
      const stored = localStorage.getItem(FILTERS_STORAGE_KEY)
      if (!stored) return empty()
      const parsed = JSON.parse(stored) as Partial<HiddenFiltersSnapshot>
      const result = empty()
      for (const track of ['primary', 'secondary'] as SubtitleTrack[]) {
        for (const axis of ['style', 'name'] as FilterAxis[]) {
          for (const value of parsed[track]?.[axis] ?? []) result[track][axis].add(value)
        }
      }
      return result
    } catch (err) {
      console.warn('Failed to load filters', err)
      return empty()
    }
  }
  const hiddenFilters =
    reactive<Record<SubtitleTrack, Record<FilterAxis, Set<string>>>>(loadHiddenFilters())

  watch(
    hiddenFilters,
    (value) => {
      try {
        const snapshot: HiddenFiltersSnapshot = {
          primary: { style: [...value.primary.style], name: [...value.primary.name] },
          secondary: { style: [...value.secondary.style], name: [...value.secondary.name] },
        }
        localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(snapshot))
      } catch (err) {
        console.warn('Failed to save filters', err)
      }
    },
    { deep: true },
  )

  const isMessageVisible = (m: SubtitleMessage) =>
    !hiddenFilters[m.track].style.has(m.style) && !hiddenFilters[m.track].name.has(m.name)

  const toggleFilter = (track: SubtitleTrack, axis: FilterAxis, value: string) => {
    const set = hiddenFilters[track][axis]
    if (set.has(value)) set.delete(value)
    else set.add(value)
  }

  // Distinct Style/Name values present per track, in first-seen order, each with a line
  // count and current hidden state. Drives the filter chip row.
  interface FilterTag {
    value: string
    count: number
    hidden: boolean
  }
  const buildTags = (track: SubtitleTrack, axis: FilterAxis): FilterTag[] => {
    const counts = new Map<string, number>()
    for (const m of messages.value) {
      if (m.track !== track) continue
      const value = axis === 'style' ? m.style : m.name
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    return Array.from(counts, ([value, count]) => ({
      value,
      count,
      hidden: hiddenFilters[track][axis].has(value),
    }))
  }
  // One descriptor per track for the filter chip row: its Style and Name tags, whether to
  // bother showing the Name group (only when some line actually carries a name), and whether
  // anything is currently hidden (gates the per-column "show all" reset).
  const filterColumns = computed(() =>
    (['primary', 'secondary'] as SubtitleTrack[]).map((track) => {
      const styleTags = buildTags(track, 'style')
      const nameTags = buildTags(track, 'name')
      return {
        track,
        styleTags,
        nameTags,
        showNames: nameTags.some((t) => t.value !== ''),
        hasHidden: hiddenFilters[track].style.size > 0 || hiddenFilters[track].name.size > 0,
      }
    }),
  )
  const showAllForTrack = (track: SubtitleTrack) => {
    hiddenFilters[track].style.clear()
    hiddenFilters[track].name.clear()
  }
  const tagLabel = (value: string) => value || '(none)'

  // The whole chip row collapses to a slim bar (session-only UI pref). When collapsed and a
  // filter is active, the bar flags it so hidden lines aren't a silent surprise.
  const filterCollapsed = ref(false)
  const anyFilterHidden = computed(() => filterColumns.value.some((c) => c.hasHidden))

  // Hovering a chip previews which lines it controls: blocks in the same track that match the
  // hovered value light up ('hl'), the rest of that track recedes ('dim'). The other track is
  // left neutral. Returns the class to add to a block (or '' when nothing is hovered).
  const hoveredFilter = ref<{ track: SubtitleTrack; axis: FilterAxis; value: string } | null>(null)
  const blockHoverClass = (m: SubtitleMessage): '' | 'hl' | 'dim' => {
    const hf = hoveredFilter.value
    if (!hf || m.track !== hf.track) return ''
    const value = hf.axis === 'style' ? m.style : m.name
    return value === hf.value ? 'hl' : 'dim'
  }

  // Reverse preview: hovering a subtitle block lights up its own Style and Name chips so you
  // can see which filters it belongs to.
  const hoveredBlock = ref<{ track: SubtitleTrack; style: string; name: string } | null>(null)
  const chipHighlighted = (track: SubtitleTrack, axis: FilterAxis, value: string): boolean => {
    const hb = hoveredBlock.value
    if (!hb || hb.track !== track) return false
    return (axis === 'style' ? hb.style : hb.name) === value
  }

  // Split the single message stream into two time-ordered columns by track, dropping any
  // line hidden by the style/name filter so everything downstream readjusts.
  const sortByTime = (a: SubtitleMessage, b: SubtitleMessage) =>
    a.sub_start - b.sub_start || a.id - b.id
  const visibleMessages = computed(() => messages.value.filter(isMessageVisible))
  const primaryMessages = computed(() =>
    visibleMessages.value.filter((m) => m.track === 'primary').sort(sortByTime),
  )
  const secondaryMessages = computed(() =>
    visibleMessages.value.filter((m) => m.track === 'secondary').sort(sortByTime),
  )

  // Google-Calendar-style overlap layout: split a lane into side-by-side columns for
  // overlapping events. Walk the time-sorted list into clusters (maximal runs that overlap)
  // and first-fit each block into the leftmost free column. Each column is then sized by how
  // densely its text fills the available height (characters ÷ duration ≈ text per unit of the
  // time-proportional block height), so every box comes out roughly full instead of some
  // cramped and some half-empty. The px/sec zoom factor cancels under normalization, so widths
  // stay stable across zoom. Returns per-block {left, width} as fractions of the lane's inner
  // width; only blocks in a multi-column cluster are mapped (a lone block stays full width).
  interface BlockSlot {
    left: number // fraction of inner lane width
    width: number
  }
  // Text "fill demand": clamped char count over clamped duration. A wordy-but-brief line wants
  // a wider column; a sparse-but-long one can stay narrow and still look full.
  const fillWeight = (m: SubtitleMessage) =>
    Math.min(80, Math.max(8, m.subtitle.length)) / Math.max(0.8, m.sub_end - m.sub_start)
  const layoutLane = (list: SubtitleMessage[]) => {
    const out = new Map<string, BlockSlot>()
    let cluster: SubtitleMessage[] = []
    let clusterEnd = -Infinity
    const flush = () => {
      if (cluster.length === 0) return
      const colEnds: number[] = [] // last sub_end placed in each column
      const colOf = new Map<string, number>()
      for (const m of cluster) {
        let c = 0
        while (c < colEnds.length && (colEnds[c] ?? -Infinity) > m.sub_start) c++
        colEnds[c] = m.sub_end
        colOf.set(m.uid, c)
      }
      const cols = colEnds.length
      if (cols > 1) {
        // Each column's weight = the most text any of its blocks carries.
        const weight = Array.from({ length: cols }, () => 0)
        for (const m of cluster) {
          const c = colOf.get(m.uid) ?? 0
          weight[c] = Math.max(weight[c] ?? 0, fillWeight(m))
        }
        const total = weight.reduce((a, b) => a + b, 0) || cols
        const leftFrac: number[] = []
        let acc = 0
        for (let c = 0; c < cols; c++) {
          leftFrac[c] = acc / total
          acc += weight[c] ?? 0
        }
        for (const m of cluster) {
          const c = colOf.get(m.uid) ?? 0
          out.set(m.uid, { left: leftFrac[c] ?? 0, width: (weight[c] ?? 0) / total })
        }
      }
      cluster = []
      clusterEnd = -Infinity
    }
    for (const m of list) {
      if (cluster.length > 0 && m.sub_start >= clusterEnd) flush()
      cluster.push(m)
      clusterEnd = Math.max(clusterEnd, m.sub_end)
    }
    flush()
    return out
  }
  const blockLayout = computed(() => {
    const map = new Map<string, BlockSlot>()
    for (const [uid, slot] of layoutLane(primaryMessages.value)) map.set(uid, slot)
    for (const [uid, slot] of layoutLane(secondaryMessages.value)) map.set(uid, slot)
    return map
  })
  const slotOf = (m: SubtitleMessage) => blockLayout.value.get(m.uid)

  // Vertical timeline: a shared time axis both columns are positioned against. Time runs at
  // `pixelsPerSecond` (configured in Settings → Display) EXCEPT inside long gaps with no subs
  // in either column, which are capped at MAX_GAP_PX so silence / seek dead-zones don't waste
  // space. The axis is therefore piecewise-linear (intentionally non-uniform).
  const PPS_MIN = 30
  const PPS_MAX = 240
  const MAX_GAP_PX = 48
  const pixelsPerSecond = computed(() => settings.value.display.timelineZoom)

  const timelineBounds = computed(() => {
    if (visibleMessages.value.length === 0) return { start: 0, end: 1 }
    let start = Infinity
    let end = -Infinity
    for (const m of visibleMessages.value) {
      if (m.sub_start < start) start = m.sub_start
      if (m.sub_end > end) end = m.sub_end
    }
    return { start: Math.max(0, Math.floor(start)), end: Math.ceil(end) }
  })

  interface TimelineSegment {
    t0: number
    t1: number
    y0: number
    y1: number
    capped: boolean // a gap whose height was clamped below true scale
  }

  // Build the piecewise time→pixel mapping: covered spans (any sub present) render at full
  // scale; gaps render at min(trueHeight, MAX_GAP_PX).
  const timeline = computed(() => {
    const segs: TimelineSegment[] = []
    if (visibleMessages.value.length === 0) return { segs, total: 0 }
    const { start, end } = timelineBounds.value
    const pps = pixelsPerSecond.value

    const intervals = visibleMessages.value
      .map((m) => ({ a: m.sub_start, b: m.sub_end }))
      .sort((x, y) => x.a - y.a)
    const covered: { a: number; b: number }[] = []
    for (const iv of intervals) {
      const last = covered[covered.length - 1]
      if (!last || iv.a > last.b) covered.push({ a: iv.a, b: Math.max(iv.b, iv.a) })
      else last.b = Math.max(last.b, iv.b)
    }

    let y = 0
    let cursor = start
    const push = (t0: number, t1: number, isGap: boolean) => {
      if (t1 <= t0) return
      const trueHeight = (t1 - t0) * pps
      const capped = isGap && trueHeight > MAX_GAP_PX
      const h = capped ? MAX_GAP_PX : trueHeight
      segs.push({ t0, t1, y0: y, y1: y + h, capped })
      y += h
    }
    for (const span of covered) {
      if (span.a > cursor) push(cursor, span.a, true)
      push(Math.max(span.a, cursor), span.b, false)
      cursor = Math.max(cursor, span.b)
    }
    if (end > cursor) push(cursor, end, true)
    return { segs, total: y }
  })

  const timelineHeight = computed(() => timeline.value.total)

  const yFor = (t: number) => {
    const { segs } = timeline.value
    const first = segs[0]
    const lastSeg = segs[segs.length - 1]
    if (!first || !lastSeg) return 0
    if (t <= first.t0) return first.y0
    for (const s of segs) {
      if (t <= s.t1) {
        const f = s.t1 === s.t0 ? 0 : (t - s.t0) / (s.t1 - s.t0)
        return s.y0 + f * (s.y1 - s.y0)
      }
    }
    return lastSeg.y1
  }

  // Inverse of yFor, for scrubbing on the ruler. Clamped to the timeline's range.
  const timeFor = (y: number) => {
    const { segs } = timeline.value
    const first = segs[0]
    const lastSeg = segs[segs.length - 1]
    if (!first || !lastSeg) return 0
    if (y <= first.y0) return first.t0
    for (const s of segs) {
      if (y <= s.y1) {
        const f = s.y1 === s.y0 ? 0 : (y - s.y0) / (s.y1 - s.y0)
        return s.t0 + f * (s.t1 - s.t0)
      }
    }
    return lastSeg.t1
  }

  const segmentAt = (t: number) => timeline.value.segs.find((s) => t >= s.t0 && t <= s.t1)

  const tickStep = computed(() => {
    const target = 64 / pixelsPerSecond.value // aim for ~64px between gutter ticks
    return [1, 2, 5, 10, 15, 20, 30, 60, 120, 300].find((s) => s >= target) ?? 600
  })
  // Ticks at nice intervals, positioned via the piecewise map. Skip any that land inside a
  // capped gap (that range is collapsed and gets a "gap" marker instead).
  const ticks = computed(() => {
    const { start, end } = timelineBounds.value
    const step = tickStep.value
    const out: { t: number; y: number }[] = []
    for (let t = Math.ceil(start / step) * step; t <= end; t += step) {
      if (segmentAt(t)?.capped) continue
      out.push({ t, y: yFor(t) })
    }
    return out
  })

  // Unlabelled ruler marks between the labelled ticks.
  const MINOR_TICK_STEP: Record<number, number> = {
    1: 0.25,
    2: 0.5,
    5: 1,
    10: 2,
    15: 5,
    20: 5,
    30: 10,
    60: 15,
    120: 30,
    300: 60,
  }
  const minorTicks = computed(() => {
    const { start, end } = timelineBounds.value
    const step = tickStep.value
    const minor = MINOR_TICK_STEP[step] ?? step / 5
    const out: number[] = []
    for (let k = Math.ceil(start / minor); k * minor <= end; k++) {
      const t = k * minor
      const ratio = t / step
      if (Math.abs(ratio - Math.round(ratio)) < 1e-6) continue // a labelled tick
      if (segmentAt(t)?.capped) continue
      out.push(yFor(t))
    }
    return out
  })

  // Collapsed gaps get a labelled marker spanning their (clamped) height.
  const gapMarkers = computed(() =>
    timeline.value.segs
      .filter((s) => s.capped)
      .map((s) => {
        const secs = Math.round(s.t1 - s.t0)
        const label = secs >= 60 ? `⋯ ${Math.floor(secs / 60)}m ${secs % 60}s` : `⋯ ${secs}s`
        return { top: s.y0, height: s.y1 - s.y0, label }
      }),
  )

  const blockStyle = (m: SubtitleMessage) => {
    const top = yFor(m.sub_start)
    const slot = slotOf(m)
    const style: Record<string, string> = {
      top: `${top}px`,
      '--tl-h': `${Math.max(40, yFor(m.sub_end) - top)}px`,
    }
    if (slot) {
      style['--left'] = String(slot.left)
      style['--width'] = String(slot.width)
    }
    return style
  }

  // Drag-to-resize the split between the primary and secondary lanes. The boundary is stored as
  // `primaryColumnFraction` (primary's share of the width after the fixed 56px time gutter) and
  // drives the `--primary-frac` CSS var; clamped so neither column can be dragged away entirely.
  const GUTTER_PX = 56
  const COLUMN_FRAC_MIN = 0.2
  const COLUMN_FRAC_MAX = 0.8
  const tlBodyRef = ref<HTMLElement | null>(null)
  const columnDragging = ref(false)

  function startColumnDrag(e: PointerEvent) {
    const body = tlBodyRef.value
    if (!body) return
    e.preventDefault()
    const handle = e.currentTarget as HTMLElement
    handle.setPointerCapture(e.pointerId)
    columnDragging.value = true
    const onMove = (ev: PointerEvent) => {
      const rect = body.getBoundingClientRect()
      const inner = rect.width - GUTTER_PX
      if (inner <= 0) return
      const frac = (ev.clientX - rect.left - GUTTER_PX) / inner
      settings.value.display.primaryColumnFraction = Math.min(
        COLUMN_FRAC_MAX,
        Math.max(COLUMN_FRAC_MIN, frac),
      )
    }
    const onUp = (ev: PointerEvent) => {
      columnDragging.value = false
      handle.releasePointerCapture(ev.pointerId)
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onUp)
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onUp)
  }

  // Scroll so the given subtitle sits just below the sticky header. The header's own height
  // cancels out (it occupies the top of the scroll content), so the target is simply its
  // y-offset on the time axis minus a small margin.
  const scrollToSubtitle = (msg: SubtitleMessage) => {
    const el = mainRef.value
    if (!el) return
    // Glide rather than jump, unless the OS asks for reduced motion.
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollTo({
      top: Math.max(0, yFor(msg.sub_start) - 16),
      behavior: reduceMotion ? 'auto' : 'smooth',
    })
  }

  function resetRows(port: number, resetPlayback = true) {
    const source = sourceFor(port)
    mediaRequests.cancel('subtitles cleared', port)
    mediaCache.deleteWhere((k) => cachedLineUid(k).startsWith(`${port}-`))
    source.messages = []
    source.selected.clear()
    source.secondarySelected.clear()
    if (resetPlayback) {
      playback.delete(port)
      source.paused = null
    }
    if (activePort.value === port) resetPreview()
  }

  // Adds a line to its source's timeline, dropping the oldest past the 200-line window.
  function appendRow(port: number, msg: SubtitleMessage) {
    const source = sourceFor(port)
    source.lastId = Math.max(source.lastId, msg.id)
    source.messages.push(msg)
    if (source.messages.length > 200) {
      const removed = source.messages.shift()!
      source.selected.delete(removed.uid)
      source.secondarySelected.delete(removed.uid)
      clearThumbHover(removed.uid)
      forgetLineMedia(removed.uid)
    }
  }

  function clearMessages() {
    const port = activePort.value
    if (port === undefined) return
    resetRows(port, false)
    ws.send({ request: 'clear' }, port)
  }

  function titleFromMediaPath(mediaPath: string): string {
    const filename = mediaPath.replace(/\\/g, '/').split('/').pop() ?? mediaPath
    let title = filename.replace(/\.[^.]+$/, '')
    const { mediaFilenameRegex, mediaFilenameRegexEnabled } = settings.value.display
    if (mediaFilenameRegexEnabled && mediaFilenameRegex) {
      try {
        title = title.replace(new RegExp(mediaFilenameRegex, 'g'), '').trim()
      } catch {
        // invalid regex - use raw title
      }
    }
    return title.trim()
  }

  function applyCleanRegex(text: string, pattern: string, enabled: boolean): string {
    if (!enabled || !pattern) return text
    try {
      return text.replace(new RegExp(pattern, 'gm'), '').trim()
    } catch {
      return text
    }
  }

  function cleanSentence(text: string): string {
    const { sentenceCleanRegex, sentenceCleanRegexEnabled } = settings.value.display
    return applyCleanRegex(text, sentenceCleanRegex, sentenceCleanRegexEnabled)
  }

  function cleanSecondary(text: string): string {
    const { secondaryCleanRegex, secondaryCleanRegexEnabled } = settings.value.display
    return applyCleanRegex(text, secondaryCleanRegex, secondaryCleanRegexEnabled)
  }

  // ── Word-card preview (Settings → Word mining) ──────────────────────────────────────
  // The preview renders the latest note of the chosen type (the note the miner would
  // update) with example sentence/audio/image values laid over the mapped fields.
  const wordPreviewBaseNote = ref<anki.NoteInfo | null>(null)
  const wordPreviewBaseLoading = ref(false)

  async function loadWordPreviewBaseNote() {
    const noteType = localSettings.value.word.noteType
    wordPreviewBaseNote.value = null
    if (!showSettings.value || !noteType || connectionStatus.value !== 'connected') return
    wordPreviewBaseLoading.value = true
    try {
      const note = await anki.getNewestNoteOfType(noteType)
      // Drop a late response for a note type that is no longer selected.
      if (localSettings.value.word.noteType === noteType) wordPreviewBaseNote.value = note
    } catch {
      // No base note: the preview falls back to placeholders.
    } finally {
      wordPreviewBaseLoading.value = false
    }
  }

  watch(
    [showSettings, () => localSettings.value.word.noteType, connectionStatus],
    () => void loadWordPreviewBaseNote(),
  )

  const PREVIEW_IMAGE_PLACEHOLDER =
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">' +
        '<rect width="320" height="180" fill="#3a4250"/>' +
        '<text x="160" y="96" font-family="sans-serif" font-size="20" fill="#cfd7e3"' +
        ' text-anchor="middle">Screenshot</text></svg>',
    )

  const lastOf = <T,>(list: T[]): T | undefined => list[list.length - 1]

  const wordPreviewExample = computed(() => {
    const primary = lastOf(primaryMessages.value)
    const secondary = lastOf(secondaryMessages.value)
    const withThumb = lastOf(messages.value.filter((m) => m.thumbnail))
    const imageSrc = withThumb?.thumbnail?.url ?? PREVIEW_IMAGE_PLACEHOLDER
    return {
      sentence:
        (primary && cleanSentence(primary.subtitle)) ||
        'Example sentence from the primary subtitle track.',
      secondary:
        (secondary && cleanSecondary(secondary.subtitle)) ||
        'Example sentence from the secondary subtitle track.',
      audio: '[sound:mpv_subtitleminer_example.mp3]',
      image: `<img src="${imageSrc}">`,
    }
  })

  // Mirrors the field updates sendSelectionToAnki makes, against the base note.
  const wordPreviewFields = computed(() => {
    const word = localSettings.value.word
    const base = wordPreviewBaseNote.value
    const example = wordPreviewExample.value
    const fields: Record<string, string> = {}
    for (const name of fieldsFor(word.noteType)) {
      // Without a real card, Yomitan-filled fields show sample word data, the rest their names.
      fields[name] = base
        ? (base.fields[name]?.value ?? '')
        : (suggestYomitanMarker(name)?.sample ?? `‹${name}›`)
    }
    const existing = (name: string) => (base ? (base.fields[name]?.value ?? '') : '')
    if (word.sentenceField) {
      fields[word.sentenceField] = preserveHtmlTags(existing(word.sentenceField), example.sentence)
    }
    if (word.secondaryField) {
      fields[word.secondaryField] = preserveHtmlTags(
        existing(word.secondaryField),
        example.secondary,
      )
    }
    if (word.audioField) fields[word.audioField] = example.audio
    if (word.imageField) fields[word.imageField] = example.image
    if (word.extraExamplesField) {
      // Show what a further example looks like, after any the card already has.
      fields[word.extraExamplesField] =
        existing(word.extraExamplesField) +
        '<div class="ex">' +
        '<div class="ex-sentence">ご飯を<b>食べ</b>に行こう</div>' +
        '<div class="ex-translation">Let\'s go eat.</div>' +
        `<div class="ex-media">${example.audio}</div>` +
        '</div>'
    }
    return fields
  })

  const wordPreviewMapped = computed(() => {
    const word = localSettings.value.word
    return wordFieldRows
      .filter((row) => row.key !== 'frontField' && word[row.key])
      .map((row) => ({ label: row.label.replace(/ field$/, ''), field: word[row.key] }))
  })

  // Note fields this app writes on word cards, for the Yomitan setup guide.
  const wordAppFields = computed(() =>
    Object.fromEntries(wordPreviewMapped.value.map((m) => [m.field, m.label])),
  )
  const currentAudio = ref<HTMLAudioElement | null>(null)
  const selectionBarRef = ref<HTMLElement | null>(null)
  const selectionBarHeight = ref(0)
  let selectionBarObserver: ResizeObserver | null = null
  const { recent, writeFields, undo, runCardFlow, sendingToAnki } = useMining<SubtitleMessage>(
    anki,
    toast,
    {
      busy: () => syncing.value || installingNoteTypes.value || deletingExample.value !== null,
      changed: (note) => mined.changed(note),
      selection: () => [getSelectedMessages(), getSelectedSecondaryMessages()],
      generation: () => selectionGeneration,
      clear: () => clearSelection(),
      browse: (id) => void browseFromToast(id),
      restored: (id) => {
        if (effectiveTargetNote.value?.noteId === id) {
          exampleModeOverride.value = null
          overwriteIndex.value = null
        }
        void updateTargetCardPreview(true)
      },
    },
  )
  const targetCardPreview = ref<string | null>(null)
  const loadingTargetCard = ref(false)

  const host = computed(() => settings.value.connection.host)
  // The server that served this page (null if none at the configured host).
  const pagePort = computed(() => servingPort(location, host.value))
  const ports = computed(() => connectionPorts(settings.value.connection.ports, pagePort.value))

  function updateLocalPorts(raw: string) {
    localPortInput.value = raw
    const parsed = raw
      .split(/[\s,]+/)
      .map((v) => parseInt(v, 10))
      .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535)
    if (parsed.length) {
      localConnection.value.ports = parsed
    }
  }

  function resetLocalConnectionDefaults() {
    localConnection.value.host = defaultSettings.connection.host
    localConnection.value.ports = [...DEFAULT_PORTS]
    localPortInput.value = localConnection.value.ports.join(', ')
  }

  const mediaPath = computed(() => active.value.path)
  const primaryTrack = computed(() => active.value.primary)
  const secondaryTrack = computed(() => active.value.secondary)
  const tracksKnown = computed(() => active.value.tracksKnown)
  watch(mediaPath, (path) => {
    document.title = path ? titleFromMediaPath(path) : 'mpv-subtitleminer'
  })

  function parseLoadedTrack(value: JsonValue | undefined): LoadedTrack | null {
    if (value === undefined || !isJsonObject(value)) return null
    return {
      id: asNumber(value.id),
      title: asString(value.title),
      lang: asString(value.lang),
      codec: asString(value.codec),
      external: value.external === true,
      file: asString(value.file),
    }
  }

  // Anki metadata value for the playing media. Empty when nothing is playing.
  function buildMetadataValue(): string {
    if (!mediaPath.value) return ''
    const title = titleFromMediaPath(mediaPath.value)
    return title ? `source:${title}` : ''
  }

  // ── Playback position (for the timeline's playhead) ────────────────────────────────────
  // Kept in plain variables, not refs: TimelinePlayhead polls playheadTime() every frame,
  // and a reactive value here would re-render the whole timeline 10 times a second.
  const playback = new Map<number, { time: number; paused: boolean; speed: number; at: number }>()
  // Don't run the line on for long if reports stop (e.g. mpv froze or the socket stalled).
  const MAX_EXTRAPOLATION_SEC = 1

  const playbackPaused = computed(() => active.value.paused)
  // While the ruler is being dragged, the playhead follows the pointer instead of mpv.
  let scrubTime: number | null = null
  // After a scrub, reports from before the seek landed are ignored so the line doesn't
  // flick back: until one arrives near the drop point, or SEEK_SETTLE_MS have passed.
  let seekPending: { time: number; until: number } | null = null
  const SEEK_SETTLE_MS = 1500
  // When the server last said mpv couldn't take a seek or pause, so a drag doesn't toast
  // once per seek.
  let lastCommandErrorAt = -Infinity

  function playheadTime(): number | null {
    if (scrubTime !== null) return scrubTime
    const p = playback.get(activePort.value ?? 0)
    if (!p) return null
    if (p.paused) return p.time
    const elapsed = Math.min((performance.now() - p.at) / 1000, MAX_EXTRAPOLATION_SEC)
    return p.time + elapsed * p.speed
  }

  const ws = useWebSocket({
    host,
    ports,
    retryDelay: 1000,
    onBinary: (frame, port) => void mediaRequests.receiveBinary(frame, port),
    onMessage: (data: JsonValue, port: number) => {
      if (!isJsonObject(data)) return
      const type = data.type
      if (typeof type !== 'string') return
      const d = data
      const source = sourceFor(port)
      if (type === 'mine' && typeof d.token === 'string' && Array.isArray(d.ids)) {
        const token = d.token
        const session = source.session
        void mineFromMpv(port, d.ids, asNumber(d.started_ms) ?? 0).then((message) => {
          ws.send({ request: 'mining_result', token, message, session_id: session }, port)
        })
        return
      }
      if (type === 'media_changed') {
        const path = asString(d.path)
        if (path !== source.path) {
          resetRows(port)
          source.path = path
        }
        return
      }

      if (type === 'tracks') {
        source.primary = parseLoadedTrack(d.primary)
        source.secondary = parseLoadedTrack(d.secondary)
        source.tracksKnown = true
        return
      }

      if (type === 'server_info') {
        const ffmpeg = d.ffmpeg !== undefined && isJsonObject(d.ffmpeg) ? d.ffmpeg : {}
        const session = asString(d.session_id) ?? ''
        if (!session || session !== source.session) {
          resetRows(port)
          source.session = session
          source.lastId = 0
          source.path = null
          source.primary = source.secondary = null
          source.tracksKnown = false
        }
        source.info = {
          version: asString(d.version) ?? '?',
          ffmpegFound: ffmpeg.found === true,
          ffmpegVersion: asString(ffmpeg.version),
          canUpdate: d.can_update === true,
        }
        if (port === updatePort) onServerVersion(source.info.version)
        // Fill in the lines this page hasn't seen: all of the current file's recent lines
        // after a reload, or the ones that came in while it was disconnected.
        ws.send({ request: 'history', after_id: source.lastId, session_id: session }, port)
        if (port === activePort.value) ws.send({ request: 'mining_page', active: true }, port)
        return
      }

      if (type === 'history') {
        const rows = Array.isArray(d.rows) ? d.rows : []
        let newest: SubtitleMessage | null = null
        for (const row of rows) {
          if (!isJsonObject(row)) continue
          const msg = parseSubtitleMessage(row, port)
          if (msg && msg.id > source.lastId) {
            appendRow(port, msg)
            newest = msg
          }
        }
        if (newest && port === activePort.value && scrubTime === null) {
          const last = newest
          void nextTick(() => scrollToSubtitle(last))
        }
        return
      }

      if (type === 'update_status') {
        if (port === (updating.value ? updatePort : activePort.value))
          onUpdateStatus(asString(d.state) ?? '', asString(d.version), asString(d.message))
        return
      }

      if (type === 'playback') {
        const time = asNumber(d.time)
        const paused = time === null ? null : d.paused === true
        source.paused = paused
        if (port === activePort.value && seekPending) {
          const settled = time !== null && Math.abs(time - seekPending.time) < 1
          if (!settled && performance.now() < seekPending.until) return
          seekPending = null
        }
        if (time === null) playback.delete(port)
        else
          playback.set(port, {
            time,
            paused: d.paused === true,
            speed: asNumber(d.speed) ?? 1,
            at: performance.now(),
          })
        return
      }

      if (type === 'subtitle') {
        const msg = parseSubtitleMessage(d, port)
        if (!msg) return
        appendRow(port, msg)
        if (port !== activePort.value) return
        // Follow the newest subtitle (works whether playback advanced or seeked), rather than
        // always jumping to the bottom of the time axis. Not while scrubbing on the ruler: the
        // seeks stream in subtitles, and scrolling would move the ruler under the pointer.
        if (scrubTime === null) void nextTick(() => scrollToSubtitle(msg))
        return
      }

      if (type === 'command_error') {
        if (port !== activePort.value) return
        const request = asString(d.request)
        // The playhead was moved to the drop point; let mpv's reports place it again.
        if (request === 'seek') seekPending = null
        const now = performance.now()
        if (now - lastCommandErrorAt < 3000) return
        lastCommandErrorAt = now
        const action = request === 'seek' ? 'seek' : 'play/pause'
        toast.error(`mpv didn't get the ${action} (${asString(d.error) ?? 'unknown error'})`)
        return
      }

      if (type === 'lagged') {
        toast.warning(
          d.truncated
            ? 'Missed updates. Restoring the last 200 subtitles.'
            : 'Missed updates. Restoring recent subtitles.',
        )
        return
      }
      if (
        type === 'thumbnail' ||
        type === 'audio' ||
        type === 'audio_range' ||
        type === 'media_error'
      ) {
        mediaRequests.receive(d, port)
      }
    },
    onStatusChange: (status, _port, message) => {
      if (status === 'connected') {
        toast.success(message)
      } else if (status === 'connecting') {
        toast.info(message)
      }
    },
  })

  function resetPreview() {
    thumbHover.value = null
    seekPending = null
    scrubTime = null
    previewSequence++
    stopAudio()
  }
  watch(activePort, resetPreview, { flush: 'sync' })
  watch(
    activePort,
    (port, old) => {
      if (old !== undefined) ws.send({ request: 'mining_page', active: false }, old)
      if (port !== undefined && sourceFor(port).info)
        ws.send({ request: 'mining_page', active: true }, port)
    },
    { flush: 'sync' },
  )
  watch(
    ws.connectedPorts,
    (ports, previous) => {
      for (const port of previous) {
        if (!ports.includes(port)) {
          mediaRequests.cancel('disconnected', port)
          playback.delete(port)
          const source = sourceFor(port)
          source.paused = null
          source.info = null
          source.tracksKnown = false
        }
      }
      if (activePort.value === undefined || !ports.includes(activePort.value))
        activePortPinned = false
      activePort.value = pickActivePort(ports, activePort.value, pagePort.value, activePortPinned)
    },
    { flush: 'sync' },
  )

  onBeforeUnmount(() => {
    mediaRequests.cancel('page closed')
    resetPreview()
    mediaCache.clear()
    ws.disconnect()
  })

  // Play/pause button and keyboard shortcut
  function togglePause() {
    if (playbackPaused.value === null) return
    sendToPort({ request: 'toggle_pause' }, activePort.value)
  }

  // Space toggles play/pause, except while typing or with the settings page open.
  // preventDefault also stops the page scrolling and a focused button being "clicked".
  function onPlayPauseKeydown(e: KeyboardEvent) {
    if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
    if (showSettings.value || playbackPaused.value === null) return
    const el = e.target as HTMLElement | null
    if (el?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))
      return
    e.preventDefault()
    togglePause()
  }
  onMounted(() => window.addEventListener('keydown', onPlayPauseKeydown))
  onBeforeUnmount(() => window.removeEventListener('keydown', onPlayPauseKeydown))

  // Opens a note in Anki's browser (card selected, fields in the editor), then asks the
  // server to bring Anki's windows to the front: AnkiConnect's own attempt is usually
  // ignored by the OS when Anki isn't the active app, and a web page can't raise another
  // app's windows. Without a connected server Anki may stay behind the browser.
  async function showNoteInAnki(noteId: number) {
    await anki.openNoteInBrowser(noteId)
    const port = activePort.value
    if (port !== undefined) ws.send({ request: 'focus_anki' }, port)
  }

  // Same, from the "Browse" action of the mined-card toast (errors become a toast).
  async function browseFromToast(noteId: number) {
    try {
      await showNoteInAnki(noteId)
    } catch (err) {
      toast.error(
        `Couldn't open Anki's browser: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  // ── Scrubbing: drag on the ruler (or the playhead's time label) to seek mpv ─────────────
  // Seeks while dragging are keyframe seeks, sent at most every SCRUB_SEND_MS so mpv can
  // keep up; letting go sends one exact seek to where the pointer ended.
  const SCRUB_SEND_MS = 80
  let scrubLastSent = 0

  function scrubTimeAt(e: PointerEvent): number | null {
    const body = tlBodyRef.value
    if (!body) return null
    return timeFor(e.clientY - body.getBoundingClientRect().top)
  }

  function sendSeek(time: number, exact: boolean) {
    sendToPort({ request: 'seek', time, exact }, activePort.value)
  }

  function onScrubStart(e: PointerEvent) {
    if (e.button !== 0 || !playback.has(activePort.value ?? 0) || timelineHeight.value <= 0) return
    const target = e.target as Element | null
    if (!target?.closest('.tl-gutter, .playhead-label')) return
    const t = scrubTimeAt(e)
    if (t === null) return
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    scrubTime = t
    scrubLastSent = performance.now()
    sendSeek(t, false)
  }

  function onScrubMove(e: PointerEvent) {
    if (scrubTime === null) return
    const t = scrubTimeAt(e)
    if (t === null) return
    scrubTime = t
    const now = performance.now()
    if (now - scrubLastSent >= SCRUB_SEND_MS) {
      scrubLastSent = now
      sendSeek(t, false)
    }
  }

  function onScrubEnd() {
    const t = scrubTime
    if (t === null) return
    scrubTime = null
    sendSeek(t, true)
    // Hold the line where it was dropped until mpv reports the new position.
    const now = performance.now()
    seekPending = { time: t, until: now + SEEK_SETTLE_MS }
    const lastPlayback = playback.get(activePort.value ?? 0)
    if (lastPlayback) Object.assign(lastPlayback, { time: t, at: now })
  }

  const updateSelectionBarHeight = () => {
    selectionBarHeight.value = selectionBarRef.value?.offsetHeight ?? 0
  }

  onMounted(() => {
    ws.connect()
    updateSelectionBarHeight()
    if (typeof ResizeObserver !== 'undefined') {
      selectionBarObserver = new ResizeObserver(() => updateSelectionBarHeight())
      if (selectionBarRef.value) {
        selectionBarObserver.observe(selectionBarRef.value)
      }
    } else if (typeof window !== 'undefined') {
      window.addEventListener('resize', updateSelectionBarHeight)
    }
  })

  onBeforeUnmount(() => {
    if (selectionBarObserver) {
      selectionBarObserver.disconnect()
      selectionBarObserver = null
      return
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', updateSelectionBarHeight)
    }
  })

  function asNumber(value: JsonValue | undefined): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  }

  function asString(value: JsonValue | undefined): string | null {
    return typeof value === 'string' ? value : null
  }

  function parseSubtitleMessage(d: JsonObject, port: number): SubtitleMessage | null {
    const id = asNumber(d.id)
    const subtitle = asString(d.subtitle)
    const sub_start = asNumber(d.sub_start)
    const sub_end = asNumber(d.sub_end)
    const time_pos = asNumber(d.time_pos)
    if (id === null || subtitle === null || sub_start === null || sub_end === null) {
      return null
    }
    const normalizedTimePos = time_pos ?? sub_start
    const track: SubtitleTrack = d.track === 'secondary' ? 'secondary' : 'primary'
    const session = sourceFor(port).session
    const uid = `${port}-${session}-${id}`
    return {
      id,
      subtitle,
      track,
      time_pos: normalizedTimePos,
      sub_start,
      sub_end,
      style: asString(d.style) ?? '',
      name: asString(d.name) ?? '',
      sourcePort: port,
      session,
      uid,
    }
  }

  const isSelected = (uid: string) => selectedMessages.value.has(uid)
  const isSelectedSecondary = (uid: string) => selectedSecondary.value.has(uid)

  // Free selection within a column: clicking toggles a block in or out, with no contiguity
  // requirement. Audio still spans the earliest selected start to the latest selected end as
  // one continuous clip (see getSelectionRange), so non-adjacent picks
  // include the gap between them rather than concatenating per-block clips.
  const toggleInColumn = (target: Ref<Set<string>>, msg: SubtitleMessage) => {
    const selected = new Set(target.value)
    if (selected.has(msg.uid)) selected.delete(msg.uid)
    else selected.add(msg.uid)
    target.value = selected
  }

  const togglePrimary = (msg: SubtitleMessage) => toggleInColumn(selectedMessages, msg)
  const toggleSecondary = (msg: SubtitleMessage) => toggleInColumn(selectedSecondary, msg)

  const clearSelection = () => {
    selectedMessages.value = new Set()
    selectedSecondary.value = new Set()
  }

  // Escape deselects everything, unless something else uses the key (settings, menus)
  // or the focus is in a text field.
  function onSelectionKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented || showSettings.value) return
    const el = e.target
    if (el instanceof HTMLElement && el.closest('input, textarea, select, [contenteditable]')) {
      return
    }
    if (selectedMessages.value.size > 0 || selectedSecondary.value.size > 0) clearSelection()
  }
  onMounted(() => window.addEventListener('keydown', onSelectionKeydown))
  onBeforeUnmount(() => window.removeEventListener('keydown', onSelectionKeydown))

  // Lines left out between selected ones in a column. The audio clip runs from the first
  // selected line to the last, so it includes them, while the card text doesn't.
  const skippedBetween = (list: SubtitleMessage[], selected: Set<string>): SubtitleMessage[] => {
    const first = list.findIndex((m) => selected.has(m.uid))
    if (first === -1) return []
    let last = first
    list.forEach((m, i) => {
      if (selected.has(m.uid)) last = i
    })
    return list.slice(first, last + 1).filter((m) => !selected.has(m.uid))
  }
  const skippedPrimary = computed(() =>
    skippedBetween(primaryMessages.value, selectedMessages.value),
  )
  const skippedSecondary = computed(() =>
    skippedBetween(secondaryMessages.value, selectedSecondary.value),
  )
  const selectionGapCount = computed(
    () => skippedPrimary.value.length + skippedSecondary.value.length,
  )
  const fillSelectionGaps = () => {
    const add = (target: Ref<Set<string>>, lines: SubtitleMessage[]) => {
      if (lines.length > 0) target.value = new Set([...target.value, ...lines.map((m) => m.uid)])
    }
    add(selectedMessages, skippedPrimary.value)
    add(selectedSecondary, skippedSecondary.value)
  }

  const getSelectedMessages = (): SubtitleMessage[] => {
    return primaryMessages.value.filter((m) => selectedMessages.value.has(m.uid))
  }

  // When only primary lines are selected, the secondary (translation) lines that line up
  // with them in time are used automatically: a secondary line matches if its midpoint
  // falls within the primary selection's span (plus a little slack for timing drift).
  // Clicking any secondary line switches to that manual selection instead.
  const AUTO_MATCH_SLACK_SEC = 0.3
  function matchingTranslations(primary: SubtitleMessage[]) {
    if (primary.length === 0) return []
    const start = Math.min(...primary.map((m) => m.sub_start)) - AUTO_MATCH_SLACK_SEC
    const end = Math.max(...primary.map((m) => m.sub_end)) + AUTO_MATCH_SLACK_SEC
    return secondaryMessages.value.filter((m) => {
      const mid = (m.sub_start + m.sub_end) / 2
      return mid >= start && mid <= end
    })
  }
  const autoSecondaryMatches = computed(() =>
    selectedSecondary.value.size ? [] : matchingTranslations(getSelectedMessages()),
  )
  const autoSecondaryUids = computed(() => new Set(autoSecondaryMatches.value.map((m) => m.uid)))
  const isAutoSecondary = (uid: string) => autoSecondaryUids.value.has(uid)

  const getSelectedSecondaryMessages = (): SubtitleMessage[] => {
    if (selectedSecondary.value.size === 0) return autoSecondaryMatches.value
    return secondaryMessages.value.filter((m) => selectedSecondary.value.has(m.uid))
  }

  const getSelectionRange = (): { first: SubtitleMessage; last: SubtitleMessage } | null => {
    const selected = getSelectedMessages()
    if (selected.length === 0) return null

    const first = selected[0]
    if (!first) return null
    const last = selected.reduce((a, b) => (a.sub_end > b.sub_end ? a : b))
    return { first, last }
  }

  const selectionRange = computed(() => {
    if (selectedMessages.value.size < 2) return null
    return getSelectionRange()
  })

  const selectionRangeAnchorUid = computed(() => selectionRange.value?.last.uid ?? null)

  const selectionAudioKey = computed(() => {
    const range = selectionRange.value
    if (!range) return null
    return `audio_range-${range.first.uid}-${range.last.id}`
  })

  const selectionAudioLoading = computed(() => {
    const key = selectionAudioKey.value
    return key ? !!loadingMedia[key] : false
  })

  const hasSelection = computed(
    () => selectedMessages.value.size > 0 || selectedSecondary.value.size > 0,
  )

  // Target card metadata for the selection bar: when it was made (note ids are creation
  // timestamps in ms) and any lookup error, so the bar can explain a disabled/failed send.
  const targetCardNoteId = ref<number | null>(null)
  const targetCardError = ref<string | null>(null)
  const offlineTarget = ref(false)
  const nowMs = ref(Date.now())

  const targetCardAgeMinutes = computed(() =>
    targetCardNoteId.value === null ? null : (nowMs.value - targetCardNoteId.value) / 60000,
  )
  const targetCardTooOld = computed(() => {
    const max = settings.value.anki.word.maxCardAgeMinutes ?? 5
    const age = targetCardAgeMinutes.value
    return max > 0 && age !== null && age > max
  })

  // A card picked by hand in the selection bar's target picker; null = newest card.
  // Cleared after a successful add (so the next sentence goes back to the newest card)
  // and whenever the word note type or deck changes.
  const pickedTarget = ref<PickedCard | null>(null)
  watch(
    () => [settings.value.anki.word.noteType, settings.value.anki.word.deck],
    () => (pickedTarget.value = null),
  )

  // Summary of the automatic (newest-card) target for the picker.
  const autoTargetLabel = computed(() => {
    const { noteType, deck, maxCardAgeMinutes } = settings.value.anki.word
    if (loadingTargetCard.value && !targetCardPreview.value) return 'looking for your newest card…'
    if (!targetCardPreview.value || targetCardAgeMinutes.value === null) {
      return `no ${noteType} card${deck ? ` in ${deck}` : ''} in the last 7 days`
    }
    const age = formatAge(targetCardAgeMinutes.value)
    return targetCardTooOld.value
      ? `“${targetCardPreview.value}”, made ${age}: over the ${maxCardAgeMinutes} min limit, pick a card instead`
      : `“${targetCardPreview.value}”, made ${age}`
  })
  const autoTargetWarning = computed(() => !targetCardPreview.value || targetCardTooOld.value)

  // Full contents of the automatic (newest) target and of the hand-picked one, kept
  // current by the poll below. Used to decide between filling the card and adding a
  // further example.
  const autoTargetNote = ref<anki.NoteInfo | null>(null)
  const pickedTargetNote = ref<anki.NoteInfo | null>(null)
  const effectiveTargetNote = computed(() =>
    pickedTarget.value ? pickedTargetNote.value : autoTargetNote.value,
  )

  // ── Fill vs. add-another-example ─────────────────────────────────────────────────────
  // "fill": write the card's main sentence/translation/audio/image fields (first example).
  // "append": keep them and add this selection as one more example.
  // A card the app has already mined (it has a translation, audio, image or extra
  // example) defaults to "append"; a fresh Yomitan card defaults to "fill". The user can
  // override per card from the selection bar.
  // "overwrite": replace one chosen example (by number) and keep the others.
  type ExampleMode = 'fill' | 'append' | 'overwrite'

  const fieldHasContent = (note: anki.NoteInfo, field: string) =>
    !!field && (note.fields[field]?.value ?? '').replace(/&nbsp;|\s/g, '') !== ''

  function isAlreadyMined(note: anki.NoteInfo): boolean {
    const { secondaryField, audioField, imageField, extraExamplesField } = settings.value.anki.word
    return [secondaryField, audioField, imageField, extraExamplesField].some((f) =>
      fieldHasContent(note, f),
    )
  }

  const noteFieldGetter = (note: anki.NoteInfo) => (field: string) =>
    note.fields[field]?.value ?? ''

  // The examples the card holds: the main one plus any extra ones.
  const noteExamples = (note: anki.NoteInfo) =>
    readExamples(noteFieldGetter(note), settings.value.anki.word)
  const exampleCount = (note: anki.NoteInfo) => noteExamples(note).length

  const alignmentWarning = (note: anki.NoteInfo) =>
    alignmentIssue(noteFieldGetter(note), settings.value.anki.word)
  const targetWarning = computed(() =>
    effectiveTargetNote.value ? alignmentWarning(effectiveTargetNote.value) : '',
  )
  const targetExamples = computed(() =>
    effectiveTargetNote.value ? noteExamples(effectiveTargetNote.value) : [],
  )

  const exampleModeOverride = ref<ExampleMode | null>(null)
  // 0-based example to replace in "overwrite" mode.
  const overwriteIndex = ref<number | null>(null)
  watch(
    () => effectiveTargetNote.value?.noteId,
    () => {
      exampleModeOverride.value = null
      overwriteIndex.value = null
    },
  )
  const chooseExampleMode = (mode: Exclude<ExampleMode, 'overwrite'>) => {
    exampleModeOverride.value = mode
    overwriteIndex.value = null
  }
  const chooseOverwrite = (index: number) => {
    exampleModeOverride.value = 'overwrite'
    overwriteIndex.value = index
  }

  // Delete one example from the target card (from the Examples menu).
  const deletingExample = ref<number | null>(null)
  const writing = computed<boolean>(
    () =>
      syncing.value ||
      installingNoteTypes.value ||
      sendingToAnki.value ||
      deletingExample.value !== null,
  )
  let selectionGeneration = 0
  watch(
    [activePort, selectedMessages, selectedSecondary],
    () => {
      selectionGeneration++
    },
    { deep: true, flush: 'sync' },
  )
  function guardSettings() {
    const snapshot = JSON.stringify(settings.value)
    return () => {
      if (JSON.stringify(settings.value) !== snapshot)
        throw new Error('Settings changed. Review the selection and try again.')
    }
  }
  async function deleteTargetExample(index: number) {
    const checkSettings = guardSettings()
    const shown = effectiveTargetNote.value
    const expected = targetExamples.value[index]
    if (!shown || !expected || writing.value) return
    deletingExample.value = index
    try {
      // Re-read the card and make sure the example is still the one the menu showed, so
      // an edit made in Anki meanwhile can't make this delete a different example.
      const note = await anki.getNote(shown.noteId)
      if (!note) throw new Error('The card no longer exists in Anki')
      checkSettings()
      const current = noteExamples(note)[index]
      if (JSON.stringify(current) !== JSON.stringify(expected)) {
        throw new Error('The card was changed in Anki. Check its examples and try again.')
      }
      const label = `Deleted example #${index + 1} on note #${note.noteId}`
      const change = await writeFields(
        note,
        deleteExample(noteFieldGetter(note), settings.value.anki.word, index),
        label,
      )
      // Keep an "Overwrite #k" choice pointing at the same example.
      if (effectiveTargetNote.value?.noteId === shown.noteId && overwriteIndex.value !== null) {
        if (overwriteIndex.value === index) {
          overwriteIndex.value = null
          exampleModeOverride.value = null
        } else if (overwriteIndex.value > index) {
          overwriteIndex.value--
        }
      }
      if (change) toast.success(label, { undoId: change.id })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete the example')
    } finally {
      await updateTargetCardPreview(true)
      deletingExample.value = null
    }
  }
  const defaultExampleMode = (note: anki.NoteInfo | null): ExampleMode =>
    note && (isAlreadyMined(note) || exampleCount(note) > 1) ? 'append' : 'fill'
  const exampleMode = computed<ExampleMode>(
    () => exampleModeOverride.value ?? defaultExampleMode(effectiveTargetNote.value),
  )
  const nextExampleNumber = computed(() =>
    effectiveTargetNote.value ? exampleCount(effectiveTargetNote.value) + 1 : 1,
  )

  watch(
    pickedTarget,
    () => {
      pickedTargetNote.value = null
      void updateTargetCardPreview(true)
    },
    { flush: 'sync' },
  )
  let previewLookup: AbortController | undefined
  let nextPoll = 0
  let pollDelay = 3000

  // `quiet` refreshes (the periodic poll) don't flash the "Loading card..." state.
  const updateTargetCardPreview = async (quiet = false, periodic = false) => {
    if (periodic && (previewLookup || Date.now() < nextPoll)) return
    previewLookup?.abort()
    nowMs.value = Date.now()
    if (!hasSelection.value || !ankiConfigured.value) {
      offlineTarget.value = false
      loadingTargetCard.value = false
      previewLookup = undefined
      targetCardPreview.value = null
      targetCardNoteId.value = null
      targetCardError.value = null
      autoTargetNote.value = null
      pickedTargetNote.value = null
      return
    }

    const lookup = new AbortController()
    previewLookup = lookup
    loadingTargetCard.value = !quiet
    try {
      const { noteType, deck, frontField } = settings.value.anki.word
      const picked = pickedTarget.value
      const [targetNote, pickedNote] = await Promise.all([
        anki.getLastNote(noteType, deck, lookup.signal),
        picked ? anki.getNote(picked.noteId, lookup.signal) : Promise.resolve(null),
      ])
      if (lookup.signal.aborted) return
      pollDelay = 3000
      autoTargetNote.value = targetNote
      // Ignore a late response for a card that is no longer the picked one.
      if (pickedTarget.value?.noteId === picked?.noteId) pickedTargetNote.value = pickedNote
      offlineTarget.value = false
      targetCardError.value = null
      targetCardNoteId.value = targetNote?.noteId ?? null

      if (targetNote) {
        let preview = ''
        if (frontField && targetNote.fields[frontField]) {
          preview = targetNote.fields[frontField].value
        } else {
          for (const field of Object.values(targetNote.fields)) {
            if (field.value) {
              preview = field.value
              break
            }
          }
        }
        preview = preview.replace(/<[^>]*>/g, '').trim()
        if (preview.length > 50) {
          preview = preview.slice(0, 50) + '…'
        }
        targetCardPreview.value = preview || `Note #${targetNote.noteId}`
      } else {
        targetCardPreview.value = null
      }
    } catch (err) {
      if (lookup.signal.aborted) return
      pollDelay = Math.min(60000, pollDelay * 2)
      offlineTarget.value = err instanceof anki.AnkiUnavailable
      if (!offlineTarget.value) {
        targetCardPreview.value = null
        targetCardNoteId.value = null
        autoTargetNote.value = null
        pickedTargetNote.value = null
      }
      targetCardError.value = err instanceof Error ? err.message : 'Could not reach Anki'
    } finally {
      if (previewLookup === lookup) {
        lookup.abort()
        previewLookup = undefined
        nextPoll = Date.now() + pollDelay
        loadingTargetCard.value = false
      }
    }
  }

  watch(
    [hasSelection, activePort, () => settings.value.anki.word],
    () => {
      offlineTarget.value = false
      autoTargetNote.value = null
      pickedTargetNote.value = null
      void updateTargetCardPreview()
    },
    { immediate: true, deep: true },
  )

  // While something is selected, keep re-checking for the target card, so a card made
  // in Yomitan after selecting the lines shows up without reselecting, and the age stays
  // current. Not in a hidden tab: there it would only be AnkiConnect traffic nobody sees,
  // so the card is checked again as soon as the tab is shown.
  const pageVisible = usePageVisible()
  const mined = useMined(
    computed(() => settings.value.anki),
    computed(() =>
      JSON.stringify([
        activePort.value,
        active.value.session,
        mediaPath.value,
        settings.value.display.sentenceCleanRegex,
        settings.value.display.sentenceCleanRegexEnabled,
      ]),
    ),
    computed(() => primaryMessages.value.map((m) => cleanSentence(m.subtitle))),
    pageVisible,
  )
  let targetCardPoll: ReturnType<typeof setInterval> | undefined
  watch(
    () => hasSelection.value && ankiConfigured.value && pageVisible.value,
    (active) => {
      clearInterval(targetCardPoll)
      targetCardPoll = active
        ? setInterval(() => void updateTargetCardPreview(true, true), 3000)
        : undefined
    },
    { immediate: true },
  )
  watch(pageVisible, (shown) => {
    if (shown && hasSelection.value && ankiConfigured.value) void updateTargetCardPreview(true)
  })
  onBeforeUnmount(() => {
    clearInterval(targetCardPoll)
    previewLookup?.abort()
  })

  const getAudioParams = (media = settings.value.media) => {
    return {
      offset_start: media.audioOffsetStart,
      offset_end: media.audioOffsetEnd,
      audio_config: {
        format: media.audioAdvanced ? media.audioAdvancedExtension : media.audioFormat,
        quality: media.audioQuality,
        filters: media.audioFilters,
        normalize: media.audioNormalize,
        fade_in_ms: media.fadeInMs,
        fade_out_ms: media.fadeOutMs,
        advanced_args: media.audioAdvanced ? media.audioAdvancedArgs : null,
      },
    }
  }

  function currentFrame(msg: SubtitleMessage, end?: SubtitleMessage) {
    const media = settings.value.media
    if (
      media.imageAdvanced ||
      media.imageAnimated ||
      media.imageFormat !== 'jpeg' ||
      media.imageCapture === 'midpoint'
    )
      return null
    const time = playback.get(msg.sourcePort)?.time
    return time !== undefined && time >= msg.sub_start && time < (end ?? msg).sub_end ? time : null
  }

  const getImageParams = (frame: number | null) => {
    const media = settings.value.media
    return {
      image_config: {
        mpv: frame === null ? null : media.imageCapture,
        format: media.imageAdvanced ? media.imageAdvancedExtension : media.imageFormat,
        quality: media.imageQuality,
        is_animated: media.imageAnimated,
        size: media.imageSize,
        advanced_args: media.imageAdvanced ? media.imageAdvancedArgs : null,
      },
    }
  }

  const sendToPort = (payload: JsonValue, port: number | undefined): boolean => {
    if (!port) return false
    return ws.send(payload, port)
  }

  const requestThumbnail = (msg: SubtitleMessage) => {
    if (!loadingMedia[mediaRequestKey(msg, 'thumbnail')]) {
      void requestMediaFromServer(msg, 'thumbnail').catch((err: Error) => toast.error(err.message))
    }
  }

  // Click the screenshot button to request it; hovering shows a floating preview once loaded.
  const onThumbButtonClick = (msg: SubtitleMessage, e: MouseEvent) => {
    requestThumbnail(msg)
    setThumbHover(msg, e)
  }

  const setThumbHover = (msg: SubtitleMessage, e: MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    thumbHover.value = {
      uid: msg.uid,
      top: Math.min(rect.bottom + 8, window.innerHeight - 256),
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 432)),
    }
  }

  const clearThumbHover = (uid: string) => {
    if (thumbHover.value?.uid === uid) thumbHover.value = null
  }

  const thumbPreview = computed(() => {
    const hover = thumbHover.value
    if (!hover) return null
    const msg = messages.value.find((m) => m.uid === hover.uid)
    if (!msg?.thumbnail?.url) return null
    return {
      src: msg.thumbnail.url,
      top: hover.top,
      left: hover.left,
    }
  })

  let previewSequence = 0
  async function requestAudio(
    first: SubtitleMessage,
    last?: SubtitleMessage,
    preview?: MediaSettings,
  ) {
    const sequence = ++previewSequence
    try {
      const data = await requestMediaFromServer(first, 'audio', last, false, preview)
      if (sequence === previewSequence) playAudio(data)
    } catch (err) {
      if (sequence === previewSequence)
        toast.error(err instanceof Error ? err.message : 'Audio preview failed')
    }
  }

  function previewAudio() {
    const range = getSelectionRange()
    if (range)
      void requestAudio(range.first, getSelectedMessages().length > 1 ? range.last : undefined, {
        ...localMedia.value,
      })
  }
  const requestSelectionAudioRange = () => {
    const range = selectionRange.value
    if (!range) return
    if (getSelectedMessages().some((m) => m.sourcePort !== range.first.sourcePort)) {
      toast.error('Selected subtitles must come from the same connection for audio.')
      return
    }
    void requestAudio(range.first, range.last)
  }

  function stopAudio() {
    const audio = currentAudio.value
    if (!audio) return
    currentAudio.value = null
    audio.pause()
    URL.revokeObjectURL(audio.src)
  }

  const playAudio = (clip: EncodedMedia) => {
    stopAudio()
    const audio = new Audio(URL.createObjectURL(clip.data))
    currentAudio.value = audio
    const release = () => {
      if (currentAudio.value === audio) stopAudio()
    }
    audio.addEventListener('ended', release, { once: true })
    audio.addEventListener('error', release, { once: true })
    void audio.play().catch(release)
  }

  // Encode before contacting Anki so a failed connection can be retried without mpv.
  async function prepareMedia(
    primaryMsgs: SubtitleMessage[],
    first: SubtitleMessage | undefined,
    last: SubtitleMessage | undefined,
    mediaId: number,
    audioField: string,
    imageField: string,
  ): Promise<Upload[]> {
    const files: Upload[] = []
    if (!first || !last) return files

    if (primaryMsgs.some((m) => m.sourcePort !== first.sourcePort)) {
      throw new Error('Select subtitles from the same connection.')
    }
    const end = primaryMsgs.length > 1 ? last : undefined
    // Both encodes must succeed before uploading anything or changing the note.
    const [audio, image] = await Promise.all([
      audioField ? requestMediaFromServer(first, 'audio', end) : undefined,
      imageField ? requestMediaFromServer(first, 'thumbnail', end) : undefined,
    ])
    const filename = (extension: string) =>
      `mpv_subtitleminer_${mediaId}_${crypto.randomUUID()}.${extension}`
    if (audio)
      files.push({
        kind: 'audio',
        data: audio.data,
        field: audioField,
        filename: filename(audio.extension),
      })
    if (image)
      files.push({
        kind: 'image',
        data: image.data,
        field: imageField,
        filename: filename(image.extension),
      })
    return files
  }

  const joinCleaned = (msgs: SubtitleMessage[], clean: (s: string) => string) =>
    msgs.map((m) => clean(m.subtitle)).join(' ')

  const escapeHtml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

  // Bold the looked-up word in a further example: reuse the bold markup Yomitan put in
  // the card's main sentence (e.g. <b>拾っ</b>) when that text recurs, otherwise bold the
  // card's front (dictionary form) if it appears verbatim.
  function highlightInExample(note: anki.NoteInfo, sentenceHtml: string): string {
    const { sentenceField, frontField } = settings.value.anki.word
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

  // Field updates that add the selection to `note` as one more example, leaving its
  // existing examples untouched.
  function buildAppendUpdates(
    note: anki.NoteInfo,
    sentence: string,
    translation: string,
    audio: string,
    image: string,
  ): Record<string, string> {
    return appendExample(noteFieldGetter(note), settings.value.anki.word, {
      sentence: sentence ? highlightInExample(note, escapeHtml(sentence)) : '',
      translation: escapeHtml(translation),
      audio,
      image,
    })
  }

  async function upload(files: Upload[]) {
    const fields: Record<string, string> = {}
    for (const file of files) {
      const stored = await anki.storeMediaFile(file.filename, file.data)
      if (!stored) throw Error('Anki returned no filename')
      fields[file.field] = file.kind === 'audio' ? `[sound:${stored}]` : `<img src="${stored}">`
    }
    return fields
  }

  async function commitDraft(
    draft: Draft,
    manual: boolean,
    check: () => void,
    beforeWrite: () => Promise<void> | void,
    shortcut = false,
    queued = false,
  ) {
    const current = draft.kind === 'word' ? settings.value.anki.word : settings.value.anki.sentence
    if (JSON.stringify(current) !== JSON.stringify(draft.config))
      throw Error('Restore the original mining settings before retrying.')
    const replacing =
      draft.kind === 'word' && draft.mode !== 'append' ? draft.shown?.noteId : undefined
    const duplicate = await mined.duplicate(draft.text, queued, replacing)
    if (duplicate) {
      if (!manual || shortcut || !window.confirm('This sentence is already in Anki. Add it again?'))
        throw Error('Already mined. Confirm on the page to add it again.')
    }
    check()
    if (draft.kind === 'sentence') {
      const { deck, noteType, tags } = draft.config
      if (!draft.files.length) await anki.getVersion()
      const fields = { ...draft.fields, ...(await upload(draft.files)) }
      check()
      await beforeWrite()
      check()
      const id = await anki.addNote(deck, noteType, fields, tags)
      mined.changed({
        noteId: id,
        modelName: noteType,
        tags,
        fields: Object.fromEntries(
          Object.entries(fields).map(([name, value], order) => [name, { value, order }]),
        ),
      })
      return { result: id, message: 'Created sentence card' }
    }
    const {
      sentenceField,
      secondaryField,
      audioField,
      imageField,
      frontField,
      noteType,
      deck,
      tags,
    } = draft.config
    let shown = draft.shown
    if (!shown) {
      if (!manual) throw Error('Confirm the destination before sending.')
      shown = draft.noteId
        ? await anki.getNote(draft.noteId)
        : (effectiveTargetNote.value ?? (await anki.getLastNote(noteType, deck)))
      if (!shown || shown.modelName !== noteType)
        throw Error('Choose a target word card on the page.')
      const name = shown.fields[frontField]?.value || shown.noteId
      if (!confirm(`Send “${draft.text || draft.translation}” to ${name} (note #${shown.noteId})?`))
        throw Error('Confirm the target to send.')
    }
    check()
    const mode = draft.shown ? draft.mode : defaultExampleMode(shown)
    const { index, label } = draft
    const expected = index === null ? undefined : noteExamples(shown)[index]
    const media = await upload(draft.files)
    const targetNote = await anki.getNote(shown.noteId)
    check()
    if (!targetNote || targetNote.modelName !== shown.modelName)
      throw Error('Target card removed or changed in Anki.')
    if (
      queued &&
      Object.entries(shown.fields).some(
        ([key, field]) => targetNote.fields[key]?.value !== field.value,
      )
    )
      throw Error('Target changed in Anki. Review the card and send again manually.')
    const fieldUpdates: Record<string, string> = {}
    let successMessage: string
    if (alignmentWarning(targetNote)) throw new Error(alignmentWarning(targetNote))
    if (mode === 'overwrite') {
      const examples = noteExamples(targetNote)
      const old = index === null ? undefined : examples[index]
      if (index === null || !old) {
        throw new Error(
          index === null
            ? 'Choose which example to overwrite'
            : `Example #${index + 1} is no longer on the card`,
        )
      }
      if (JSON.stringify(expected) !== JSON.stringify(old))
        throw new Error('Example changed in Anki. Review it before overwriting.')
      const sentence = draft.text ? escapeHtml(draft.text) : ''
      const translation = draft.translation ? escapeHtml(draft.translation) : ''
      // Keep the old example's highlighting (e.g. the bold looked-up word) where the
      // same text recurs; otherwise highlight it as a newly added example would be.
      const kept = preserveHtmlTags(old.sentence, sentence)
      const sentenceHtml =
        kept !== sentence || !sentence ? kept : highlightInExample(targetNote, sentence)
      Object.assign(
        fieldUpdates,
        overwriteExample(noteFieldGetter(targetNote), settings.value.anki.word, index, {
          sentence: sentenceHtml,
          translation,
          audio: audioField ? (media[audioField] ?? '') : '',
          image: imageField ? (media[imageField] ?? '') : '',
        }),
      )
      successMessage = `Overwrote example #${index + 1}${label ? ` on “${label}”` : ''}`
    } else if (mode === 'append') {
      Object.assign(
        fieldUpdates,
        buildAppendUpdates(
          targetNote,
          draft.text ? draft.text : '',
          draft.translation ? draft.translation : '',
          audioField ? (media[audioField] ?? '') : '',
          imageField ? (media[imageField] ?? '') : '',
        ),
      )
      successMessage = `Added example #${exampleCount(targetNote) + 1}${label ? ` to “${label}”` : ''}`
    } else {
      if (sentenceField && draft.text) {
        // Keep Yomitan's bold on the looked-up word, or bold the card's front when the
        // sentence has none, the same as for further examples.
        fieldUpdates[sentenceField] = highlightInExample(targetNote, escapeHtml(draft.text))
      }

      if (secondaryField && draft.translation) {
        const existing = targetNote.fields[secondaryField]?.value ?? ''
        fieldUpdates[secondaryField] = preserveHtmlTags(existing, escapeHtml(draft.translation))
      }

      Object.assign(fieldUpdates, media)
      successMessage = `Filled${label ? ` “${label}”` : ' the card'} with this sentence`
    }

    if (Object.keys(fieldUpdates).length === 0) throw Error('No mapped fields to write.')

    if (
      mode === 'fill' &&
      alignmentIssue(
        (field) => fieldUpdates[field] ?? noteFieldGetter(targetNote)(field),
        settings.value.anki.word,
      )
    ) {
      throw new Error(
        'Filling would misalign existing examples. Choose an example to overwrite instead.',
      )
    }

    if (
      mode === 'fill' &&
      Object.keys(fieldUpdates).some(
        (field) => noteFieldGetter(shown)(field) !== noteFieldGetter(targetNote)(field),
      )
    ) {
      throw new Error('Card fields changed in Anki. Review them before filling.')
    }
    await beforeWrite()
    check()
    const change = await writeFields(targetNote, fieldUpdates, successMessage)
    if (!change) throw Error('No field changes.')
    void updateTargetCardPreview(true)
    if (tags.length > 0) {
      // The fields are already committed at this point, so a tagging
      // failure must not be reported as a failed send (which would invite
      // a duplicate re-send); warn and continue to the success path.
      try {
        await anki.addTags([targetNote.noteId], tags.join(' '))
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'unknown error'
        toast.warning(`Card updated, but adding tags failed: ${reason}`)
      }
    }
    return { result: change, message: successMessage }
  }

  const offline = useOfflineQueue(
    toast,
    () => writing.value,
    async (draft, manual, beforeWrite) => {
      const { message, result } = await commitDraft(
        draft,
        manual,
        guardSettings(),
        beforeWrite,
        false,
        true,
      )
      toast.success(message, { undoId: typeof result === 'number' ? undefined : result.id })
    },
  )
  const { pending, syncing } = offline
  function review(id: string, reason: string) {
    if (!reason || confirm(reason + '\n\nRetry this change now?')) void offline.retry(id)
  }

  async function mineFromMpv(port: number, ids: JsonValue[], started: number) {
    // A suspended tab can deliver a keypress long after the target card has changed.
    if (Date.now() - started > 10000) return 'Shortcut expired. Check the mining page.'
    if (port !== activePort.value) return 'Select this video on the mining page'
    const lines = primaryMessages.value.filter((m) => ids.includes(m.id))
    if (lines.length !== 1)
      return lines.length
        ? 'Overlapping subtitles. Select one on the page.'
        : 'Current line hidden or missing from the timeline'
    return sendSelectionToAnki([lines, matchingTranslations(lines)], started)
  }
  const sendSelectionToAnki = async (
    shortcut?: [SubtitleMessage[], SubtitleMessage[]],
    pressedAt = Date.now(),
  ) => {
    if (!ankiConfigured.value) return 'Configure the word note type on the mining page'
    let successMessage = ''
    return runCardFlow(
      'Failed to add to Anki',
      (count) => successMessage || `Added ${count} subtitle(s) to Anki`,
      async ({ primaryMsgs, secondaryMsgs, first, last, mediaId }) => {
        const config = settings.value.anki.word
        const { audioField, imageField, noteType, deck, frontField } = config
        const picked = pickedTarget.value
        const checkSettings = guardSettings()
        const generation = selectionGeneration
        const lookup = shortcut && !hasSelection.value
        let shown = effectiveTargetNote.value
        if (lookup) {
          try {
            shown = picked
              ? await anki.getNote(picked.noteId)
              : await anki.getLastNote(noteType, deck)
            if (!shown) throw Error('No matching card in Anki.')
          } catch (err) {
            if (!(err instanceof anki.AnkiUnavailable)) throw err
            shown = null
          }
        }
        checkSettings()
        if (lookup && (generation !== selectionGeneration || picked !== pickedTarget.value))
          throw Error('Target changed. Check the mining page.')
        if (!shown && !lookup && !offlineTarget.value)
          throw Error('Wait for the target card to load.')
        if (shown && picked && picked.noteId !== shown.noteId)
          throw Error('Wait for the target card to load.')
        if (shown && alignmentWarning(shown)) throw Error(alignmentWarning(shown))
        const mode = lookup ? defaultExampleMode(shown) : exampleMode.value
        const index = lookup ? null : overwriteIndex.value
        const label =
          picked?.label ??
          (lookup
            ? shown?.fields[frontField]?.value.replace(/<[^>]*>/g, '').slice(0, 50)
            : targetCardPreview.value) ??
          ''
        // The age limit guards the automatic "newest card" choice against adding to a
        // stale card by accident; a card picked by hand is used whatever its age.
        const maxAgeMinutes = settings.value.anki.word.maxCardAgeMinutes ?? 5
        if (shown && !picked && maxAgeMinutes > 0) {
          const thresholdMs = maxAgeMinutes * 60000

          if (Date.now() - shown.noteId > thresholdMs) {
            throw new Error(
              `The newest card is too old (> ${maxAgeMinutes} minutes). Pick the card from the target list instead.`,
            )
          }
        }
        const draft: Draft = {
          kind: 'word',
          config,
          shown,
          noteId: picked?.noteId,
          mode,
          index,
          label,
          text: joinCleaned(primaryMsgs, cleanSentence),
          translation: joinCleaned(secondaryMsgs, cleanSecondary),
          files: await prepareMedia(primaryMsgs, first, last, mediaId, audioField, imageField),
        }
        const check = () => {
          checkSettings()
          if (
            shortcut &&
            (Date.now() - pressedAt > 270000 ||
              !first ||
              activePort.value !== first.sourcePort ||
              !ws.connectedPorts.value.includes(first.sourcePort) ||
              !primaryMessages.value.some((m) => m.uid === first?.uid))
          )
            throw new Error('Shortcut expired or video changed. Check the mining page.')
        }
        check()
        if (!shown) return offline.save(draft, false)
        let started = false
        try {
          const saved = await commitDraft(
            draft,
            true,
            check,
            () => {
              started = true
            },
            !!shortcut,
          )
          successMessage = saved.message
          if (
            generation === selectionGeneration &&
            picked === pickedTarget.value &&
            mode === exampleMode.value &&
            index === overwriteIndex.value
          ) {
            if (picked) pickedTarget.value = null
            exampleModeOverride.value = null
            overwriteIndex.value = null
          }
          return saved.result
        } catch (error) {
          if (error instanceof anki.AnkiUnavailable) return offline.save(draft, started)
          throw error
        }
      },
      shortcut,
    )
  }

  // Create a brand-new sentence card via addNote (no existing Yomitan card).
  const createSentenceCard = async () => {
    if (!sentenceConfigured.value) return
    // Without a primary line there is no text to build the note around, and
    // Anki rejects a note whose first field is empty.
    if (getSelectedMessages().length === 0) {
      toast.error('Select at least one primary-column subtitle to create a sentence card.')
      return
    }
    await runCardFlow(
      'Failed to create sentence card',
      (count) => `Created sentence card from ${count} subtitle(s)`,
      async ({ primaryMsgs, secondaryMsgs, first, last, mediaId }) => {
        const { primaryField, secondaryField, audioField, imageField, metadataField } =
          settings.value.anki.sentence

        const checkSettings = guardSettings()
        const fields: Record<string, string> = {}

        if (primaryField && primaryMsgs.length > 0) {
          fields[primaryField] = escapeHtml(joinCleaned(primaryMsgs, cleanSentence))
        }

        if (secondaryField && secondaryMsgs.length > 0) {
          fields[secondaryField] = escapeHtml(joinCleaned(secondaryMsgs, cleanSecondary))
        }

        if (metadataField) {
          const metadata = buildMetadataValue()
          if (metadata) fields[metadataField] = escapeHtml(metadata)
        }

        const draft: Draft = {
          kind: 'sentence',
          config: settings.value.anki.sentence,
          text: joinCleaned(primaryMsgs, cleanSentence),
          fields,
          files: await prepareMedia(primaryMsgs, first, last, mediaId, audioField, imageField),
        }
        checkSettings()
        let started = false
        try {
          return (
            await commitDraft(draft, true, checkSettings, () => {
              started = true
            })
          ).result
        } catch (error) {
          if (error instanceof anki.AnkiUnavailable) return offline.save(draft, started)
          throw error
        }
      },
    )
  }

  // The in-flight request key for some media: one line, or a range from `msg` to `end`.
  function mediaRequestKey(msg: SubtitleMessage, type: MediaKind, end?: SubtitleMessage) {
    const kind = type === 'audio' && end ? 'audio_range' : type
    const prefix = kind === 'thumbnail' ? 'thumb' : kind
    const frame = type === 'thumbnail' ? currentFrame(msg, end) : null
    return `${prefix}-${msg.uid}${end ? `-${end.id}` : ''}${frame === null ? '' : '@' + frame}`
  }

  // `lowPriority`: a prefetch. The server runs those one at a time behind everything else,
  // and the request can be abandoned (see prefetchSelection).
  async function requestMediaFromServer(
    msg: SubtitleMessage,
    type: MediaKind,
    end?: SubtitleMessage,
    lowPriority = false,
    preview?: MediaSettings,
  ): Promise<EncodedMedia> {
    if (
      msg.session !== sourceFor(msg.sourcePort).session ||
      (end && (end.session !== msg.session || end.sourcePort !== msg.sourcePort))
    )
      throw new Error('Subtitle source changed.')
    const frame = type === 'thumbnail' ? currentFrame(msg, end) : null
    const params = type === 'thumbnail' ? getImageParams(frame) : getAudioParams(preview)
    const config = JSON.stringify(params)
    const cacheKey = `${type}|${msg.uid}|${end?.id ?? ''}|${config}|${frame ?? ''}`
    const cached = mediaCache.get(cacheKey)
    if (cached) {
      if (!end && !preview) msg[type] = cached.media
      return cached.media
    }
    const image = 'image_config' in params
    const extension =
      (image ? params.image_config.format : params.audio_config.format)
        .toLowerCase()
        .replace(/^\.+/, '')
        .replace(/_animated$/, '')
        .replace(/^jpeg$/, 'jpg') || (image ? 'jpg' : 'mp3')
    if (!/^[a-z0-9]+$/.test(extension)) throw new Error('Invalid media extension')
    const audioTypes: Record<string, string> = {
      mp3: 'audio/mpeg',
      opus: 'audio/ogg; codecs=opus',
      m4a: 'audio/mp4',
    }
    const mime = image
      ? 'image/' + (extension === 'jpg' ? 'jpeg' : extension)
      : (audioTypes[extension] ?? 'audio/' + extension)
    const kind = type === 'audio' && end ? 'audio_range' : type
    const key = mediaRequestKey(msg, type, end) + (preview ? config : '')
    const raw = await mediaRequests.request(
      key,
      msg.sourcePort,
      {
        request: kind,
        ...(msg.session ? { session_id: msg.session } : {}),
        ...(kind === 'audio_range' ? { start_id: msg.id } : { id: msg.id }),
        ...(end ? { end_id: end.id } : {}),
        ...params,
      },
      (end ?? msg).sub_end - msg.sub_start,
      'image_config' in params && params.image_config.is_animated,
      lowPriority,
    )
    // Multiple consumers can share a pending request. Only create one preview URL.
    const existing = mediaCache.get(cacheKey)
    if (existing) return existing.media
    const data = raw.slice(0, raw.size, mime)
    const result: EncodedMedia = { data, extension }
    if (!preview && sourceFor(msg.sourcePort).messages.some((m) => m.uid === msg.uid)) {
      if (!end && image) result.url = URL.createObjectURL(data)
      mediaCache.set(cacheKey, { data, media: result, line: end ? undefined : { msg, type } })
      if (!end) msg[type] = result
    }
    return result
  }

  // ── Prefetch: encode the selection's media while paused ──────────────────────────────────
  // Lines are usually selected with playback paused, just before sending them to Anki. Once
  // the selection has been still for PREFETCH_DELAY_MS, the screenshot and audio that a
  // send would use are requested quietly, so they're usually ready when Send is pressed.
  // Changing the selection abandons them (the server stops encoding).
  const PREFETCH_DELAY_MS = 600
  let prefetchTimer: ReturnType<typeof setTimeout> | undefined
  let prefetchKeys: string[] = []

  function prefetchSelection() {
    const range = getSelectionRange()
    const primary = getSelectedMessages()
    if (!range || playbackPaused.value !== true) return
    if (primary.some((m) => m.sourcePort !== range.first.sourcePort)) return
    // The same first/end line that buildMediaFields uses.
    const end = primary.length > 1 ? range.last : undefined
    const { word, sentence } = settings.value.anki
    const wanted: Record<MediaKind, boolean> = {
      audio: !!(word.audioField || sentence.audioField),
      thumbnail: !!(word.imageField || sentence.imageField),
    }
    for (const type of ['audio', 'thumbnail'] as const) {
      if (!wanted[type]) continue
      prefetchKeys.push(mediaRequestKey(range.first, type, end))
      void requestMediaFromServer(range.first, type, end, true).catch(() => {})
    }
  }

  function schedulePrefetch() {
    clearTimeout(prefetchTimer)
    if (playbackPaused.value === true && selectedMessages.value.size > 0)
      prefetchTimer = setTimeout(prefetchSelection, PREFETCH_DELAY_MS)
  }

  // A different selection no longer needs the old one's media.
  watch([selectedMessages, activePort], () => {
    for (const key of prefetchKeys) mediaRequests.abandon(key)
    prefetchKeys = []
    schedulePrefetch()
  })
  // Pausing with lines already selected prefetches too; resuming lets running ones finish.
  watch(playbackPaused, schedulePrefetch)
  onBeforeUnmount(() => clearTimeout(prefetchTimer))
</script>

<template>
  <div class="app" :style="{ '--selection-bar-height': `${selectionBarHeight}px` }">
    <header class="topbar">
      <div class="brand">
        <span class="title">mpv-subtitleminer</span>
        <span
          class="version"
          :title="
            serverInfo && serverInfo.version !== PAGE_VERSION
              ? `Page v${PAGE_VERSION}, server v${serverInfo.version}`
              : `Version ${PAGE_VERSION}`
          "
          >v{{ PAGE_VERSION }}</span
        >
        <button
          v-if="updateAvailable && latestRelease && (serverInfo?.canUpdate || updating)"
          class="update-pill"
          type="button"
          :disabled="updating"
          :title="
            updatePhase === 'error'
              ? `Update failed: ${updateMessage}. Click to try again.`
              : `You have v${installedVersion}. Downloads and installs v${latestRelease.version}, then restarts the server.`
          "
          @click="updateNow"
        >
          {{
            updatePhase === 'running'
              ? 'Updating…'
              : updatePhase === 'restarting'
                ? 'Restarting…'
                : `Update to v${latestRelease.version}`
          }}
        </button>
        <button
          v-else-if="updatePhase === 'restart-mpv'"
          class="update-pill"
          type="button"
          title="The update is installed, but the server didn't restart on its own"
          @click="openSettings('connection')"
        >
          Restart mpv to finish updating
        </button>
        <a
          v-else-if="updateAvailable && latestRelease"
          class="update-pill"
          :href="latestRelease.url"
          target="_blank"
          rel="noopener noreferrer"
          :title="`You have v${installedVersion}. Open the release page.`"
          >v{{ latestRelease.version }} available</a
        >
        <span class="status" :data-state="ws.status.value">
          <span class="dot" aria-hidden="true"></span>
          <span class="label">{{ ws.status.value }}</span>
          <select
            v-if="ws.connectedPorts.value.length > 1"
            v-model="activePort"
            aria-label="Active mpv instance"
            class="port"
            @change="activePortPinned = true"
          >
            <option v-for="port in ws.connectedPorts.value" :key="port" :value="port">
              {{ port }} ·
              {{ sourceFor(port).path ? titleFromMediaPath(sourceFor(port).path!) : 'mpv' }}
            </option>
          </select>
          <span v-else-if="activePort" class="port">({{ activePort }})</span>
        </span>
      </div>
      <div class="controls">
        <button
          class="btn play-pause"
          type="button"
          :disabled="playbackPaused === null"
          :title="playbackPaused ? 'Play (Space)' : 'Pause (Space)'"
          :aria-label="playbackPaused ? 'Play' : 'Pause'"
          @click="togglePause"
        >
          {{ playbackPaused === false ? '❚❚ Pause' : '▶ Play' }}
        </button>
        <button class="btn" type="button" @click="ws.connect">Connect</button>
        <button class="btn ghost" type="button" @click="ws.disconnect">Disconnect</button>
        <button class="btn ghost" type="button" @click="clearMessages">Clear</button>
        <details v-if="pending.length" class="recent">
          <summary class="btn">{{ pending.length }} pending</summary>
          <div class="recent-list">
            <small
              >Pending changes and media are saved in this browser. Safe retries run every 15
              seconds while this page is visible.</small
            >
            <div v-for="entry in pending" :key="entry.id">
              <span
                >{{ entry.label }}<br /><small>{{
                  entry.reason || 'Waiting for Anki'
                }}</small></span
              >
              <button class="btn" :disabled="writing" @click="review(entry.id, entry.reason)">
                {{ entry.reason ? 'Review' : 'Retry' }}
              </button>
              <button class="btn" :disabled="writing" @click="offline.discard(entry.id)">
                Discard
              </button>
            </div>
          </div>
        </details>
        <details v-if="recent.length" class="recent">
          <summary class="btn">Recent changes</summary>
          <div class="recent-list">
            <small>Undo restores example fields only. Tags and uploaded files stay in Anki.</small>
            <div v-for="entry in recent" :key="entry.id">
              <span>{{ entry.label }}</span>
              <button class="btn" type="button" @click="browseFromToast(entry.noteId)">
                Browse
              </button>
              <button class="btn" type="button" :disabled="writing" @click="undo(entry.id)">
                Undo
              </button>
            </div>
          </div>
        </details>
        <button class="btn ghost" type="button" @click="openSettings()">⚙ Settings</button>
      </div>
      <NowPlaying
        v-if="ws.status.value === 'connected'"
        class="topbar-now-playing"
        :media-path="mediaPath"
        :primary="primaryTrack"
        :secondary="secondaryTrack"
        :tracks-known="tracksKnown"
      />
    </header>

    <main ref="mainRef" class="main">
      <div v-if="messages.length === 0" class="empty">Waiting for subtitles...</div>
      <div
        v-else
        class="timeline"
        :class="{ 'hide-secondary': !settings.display.showSecondaryColumn }"
        :style="{ '--primary-frac': settings.display.primaryColumnFraction }"
      >
        <div class="tl-sticky">
          <div class="tl-head">
            <div class="tl-head-gutter">time</div>
            <div class="tl-head-col primary">
              <span>Primary</span>
              <button
                v-if="!settings.display.showSecondaryColumn"
                class="tl-head-toggle"
                type="button"
                title="Show secondary column"
                @click="settings.display.showSecondaryColumn = true"
              >
                + Secondary
              </button>
            </div>
            <div class="tl-head-col secondary">
              <span>Secondary</span>
              <button
                class="tl-head-toggle"
                type="button"
                title="Hide secondary column"
                @click="settings.display.showSecondaryColumn = false"
              >
                Hide
              </button>
            </div>
            <div
              class="tl-divider"
              :class="{ dragging: columnDragging }"
              title="Drag to resize columns"
              @pointerdown="startColumnDrag"
            ></div>
          </div>

          <!-- Style/Name filter chips: a UI-only display filter. Each chip toggles whether
               lines with that ASS Style or Name show in its column; nothing is sent to mpv. -->
          <div class="tl-filter" :class="{ collapsed: filterCollapsed }">
            <button
              class="tl-filter-toggle"
              type="button"
              :title="filterCollapsed ? 'Show style/name filters' : 'Hide style/name filters'"
              :aria-expanded="!filterCollapsed"
              @click="filterCollapsed = !filterCollapsed"
            >
              <svg
                class="chev"
                viewBox="0 0 24 24"
                width="12"
                height="12"
                fill="none"
                stroke="currentColor"
                stroke-width="2.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
            <button
              v-if="filterCollapsed"
              class="tl-filter-summary"
              type="button"
              @click="filterCollapsed = false"
            >
              Style / Name filter
              <span v-if="anyFilterHidden" class="tl-filter-active">· active</span>
            </button>
            <div
              v-for="col in filterColumns"
              v-show="!filterCollapsed"
              :key="col.track"
              class="tl-filter-col"
              :class="col.track"
            >
              <!-- Style and Name each get their own row so the two axes don't run together. -->
              <div v-if="col.styleTags.length" class="tl-filter-group">
                <span class="tl-filter-label">Style:</span>
                <button
                  v-for="tag in col.styleTags"
                  :key="`s-${tag.value}`"
                  class="tl-chip"
                  :class="{ off: tag.hidden, hot: chipHighlighted(col.track, 'style', tag.value) }"
                  type="button"
                  :title="`${tag.hidden ? 'Show' : 'Hide'} ${tagLabel(tag.value)} (${tag.count})`"
                  @click="toggleFilter(col.track, 'style', tag.value)"
                  @mouseenter="
                    hoveredFilter = { track: col.track, axis: 'style', value: tag.value }
                  "
                  @mouseleave="hoveredFilter = null"
                >
                  <span class="tl-chip-text">{{ tagLabel(tag.value) }}</span>
                  <span class="tl-chip-count">{{ tag.count }}</span>
                </button>
              </div>
              <div v-if="col.showNames" class="tl-filter-group">
                <span class="tl-filter-label">Name:</span>
                <button
                  v-for="tag in col.nameTags"
                  :key="`n-${tag.value}`"
                  class="tl-chip"
                  :class="{ off: tag.hidden, hot: chipHighlighted(col.track, 'name', tag.value) }"
                  type="button"
                  :title="`${tag.hidden ? 'Show' : 'Hide'} ${tagLabel(tag.value)} (${tag.count})`"
                  @click="toggleFilter(col.track, 'name', tag.value)"
                  @mouseenter="hoveredFilter = { track: col.track, axis: 'name', value: tag.value }"
                  @mouseleave="hoveredFilter = null"
                >
                  <span class="tl-chip-text">{{ tagLabel(tag.value) }}</span>
                  <span class="tl-chip-count">{{ tag.count }}</span>
                </button>
              </div>
              <button
                v-if="col.hasHidden"
                class="tl-chip show-all"
                type="button"
                title="Show all in this column"
                @click="showAllForTrack(col.track)"
              >
                show all
              </button>
            </div>
          </div>
        </div>

        <div
          ref="tlBodyRef"
          class="tl-body"
          :style="{ height: `${timelineHeight}px` }"
          @pointerdown="onScrubStart"
          @pointermove="onScrubMove"
          @pointerup="onScrubEnd"
          @pointercancel="onScrubEnd"
        >
          <div
            class="tl-gutter"
            :class="{ scrubbable: ws.status.value === 'connected' }"
            :title="ws.status.value === 'connected' ? 'Drag to scrub through the video' : undefined"
          >
            <div
              v-for="y in minorTicks"
              :key="`minor-${y}`"
              class="tl-tick minor"
              :style="{ top: `${y}px` }"
            ></div>
            <div
              v-for="tick in ticks"
              :key="tick.t"
              class="tl-tick"
              :style="{ top: `${tick.y}px` }"
            >
              <span class="tl-tick-label">{{ formatTimestamp(tick.t) }}</span>
            </div>
          </div>

          <!-- Faint lines across both columns at each labelled tick, behind the subtitles. -->
          <div
            v-for="tick in ticks"
            :key="`grid-${tick.t}`"
            class="tl-gridline"
            :style="{ top: `${tick.y}px` }"
          ></div>

          <div
            v-for="(gap, i) in gapMarkers"
            :key="`gap-${i}`"
            class="tl-gap"
            :style="{ top: `${gap.top}px`, height: `${gap.height}px` }"
          >
            <span class="tl-gap-label">{{ gap.label }}</span>
          </div>

          <div class="tl-lane primary">
            <div
              v-for="message in primaryMessages"
              :key="message.uid"
              class="tl-block"
              :class="[
                { sel: isSelected(message.uid), cal: !!slotOf(message) },
                blockHoverClass(message),
              ]"
              :style="blockStyle(message)"
              @click="togglePrimary(message)"
              @mouseenter="
                hoveredBlock = { track: message.track, style: message.style, name: message.name }
              "
              @mouseleave="hoveredBlock = null"
            >
              <span class="tl-text" :style="{ fontSize: settings.display.subtitleFontSize + '%' }"
                ><strong
                  v-if="mined.marked(cleanSentence(message.subtitle))"
                  title="Already mined"
                  style="color: #69dbab"
                  >✓ </strong
                >{{ cleanSentence(message.subtitle) }}</span
              >
              <div class="tl-actions">
                <button
                  class="icon-btn compact"
                  :class="{
                    loading: loadingMedia[mediaRequestKey(message, 'thumbnail')],
                    active: message.thumbnail,
                  }"
                  title="Screenshot (hover to preview)"
                  @click.stop="onThumbButtonClick(message, $event)"
                  @mouseenter="setThumbHover(message, $event)"
                  @mouseleave="clearThumbHover(message.uid)"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                    <circle cx="8.5" cy="8.5" r="1.5" />
                    <polyline points="21 15 16 10 5 21" />
                  </svg>
                </button>
                <button
                  class="icon-btn compact"
                  :class="{ loading: loadingMedia[`audio-${message.uid}`], active: message.audio }"
                  title="Play audio"
                  @click.stop="requestAudio(message)"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </svg>
                </button>
                <button
                  v-if="selectionRangeAnchorUid === message.uid"
                  class="icon-btn compact"
                  :class="{ loading: selectionAudioLoading }"
                  :disabled="selectionAudioLoading"
                  title="Play selected range"
                  @click.stop="requestSelectionAudioRange"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </svg>
                </button>
              </div>
            </div>
          </div>

          <div class="tl-lane secondary">
            <div
              v-for="message in secondaryMessages"
              :key="message.uid"
              class="tl-block secondary"
              :class="[
                {
                  sel: isSelectedSecondary(message.uid),
                  auto: isAutoSecondary(message.uid),
                  cal: !!slotOf(message),
                },
                blockHoverClass(message),
              ]"
              :style="blockStyle(message)"
              @click="toggleSecondary(message)"
              @mouseenter="
                hoveredBlock = { track: message.track, style: message.style, name: message.name }
              "
              @mouseleave="hoveredBlock = null"
            >
              <span
                class="tl-text"
                :style="{ fontSize: settings.display.secondaryFontSize + '%' }"
                >{{ cleanSecondary(message.subtitle) }}</span
              >
            </div>
          </div>

          <TimelinePlayhead
            v-if="timelineHeight > 0"
            :time-now="playheadTime"
            :y-for="yFor"
            :start="timelineBounds.start"
            :end="timelineBounds.end"
          />
        </div>
      </div>
    </main>

    <div
      ref="selectionBarRef"
      class="selection-bar"
      :class="{ inactive: selectedMessages.size === 0 && selectedSecondary.size === 0 }"
    >
      <div class="selection-left">
        <template v-if="selectedMessages.size > 0 || selectedSecondary.size > 0">
          <span class="selection-count">
            {{ selectedMessages.size }} primary
            <span v-if="selectedSecondary.size > 0" class="selection-sub"
              >· {{ selectedSecondary.size }} secondary</span
            >
            <span
              v-else-if="autoSecondaryMatches.length > 0"
              class="selection-sub"
              title="Matching secondary lines are included automatically. Click a secondary line to choose them yourself."
              >· {{ autoSecondaryMatches.length }} secondary (auto)</span
            >
            <span v-else class="selection-sub">· 0 secondary</span>
          </span>
          <span
            v-if="selectionGapCount > 0"
            class="selection-gap"
            role="status"
            :title="`The selected lines aren't next to each other. The audio clip still runs from the first selected line to the last, so it includes the ${selectionGapCount === 1 ? 'line' : 'lines'} in between, but the card's text won't.`"
          >
            ⚠ Gap: {{ selectionGapCount }} {{ selectionGapCount === 1 ? 'line' : 'lines' }} in
            between {{ selectionGapCount === 1 ? "isn't" : "aren't" }} selected
            <button type="button" class="selection-gap-fix" @click="fillSelectionGaps">
              Include {{ selectionGapCount === 1 ? 'it' : 'them' }}
            </button>
          </span>
          <span v-if="!ankiConfigured" class="target-card error">
            Word mining isn't set up on this page.
            <a href="#" @click.prevent="openSettings('word')">Open Settings</a>
          </span>
          <span v-else-if="targetCardError" class="target-card error" :title="targetCardError"
            >Can't reach Anki: {{ targetCardError }}</span
          >
          <TargetCardPicker
            v-else
            v-model="pickedTarget"
            :note-type="settings.anki.word.noteType"
            :deck="settings.anki.word.deck"
            :front-field="settings.anki.word.frontField"
            :sentence-field="settings.anki.word.sentenceField"
            :auto-label="autoTargetLabel"
            :auto-warning="autoTargetWarning"
            :auto-note-id="targetCardPreview ? targetCardNoteId : null"
            :open-in-anki="showNoteInAnki"
          />
          <div v-if="effectiveTargetNote && targetWarning" class="selection-hint" role="alert">
            {{ targetWarning }}
            <button class="btn" type="button" @click="browseFromToast(effectiveTargetNote.noteId)">
              Open in Anki
            </button>
          </div>
          <div
            v-else-if="ankiConfigured && !targetCardError && effectiveTargetNote"
            class="mode-toggle"
            role="group"
            aria-label="How to add to the card"
          >
            <button
              type="button"
              :class="{ active: exampleMode === 'fill' }"
              title="Put this sentence in the card's main sentence, translation, audio and screenshot fields (replacing what's there)"
              @click="chooseExampleMode('fill')"
            >
              Fill card
            </button>
            <button
              type="button"
              :class="{ active: exampleMode === 'append' }"
              title="Keep the card's existing sentence(s) and add this one as another example"
              @click="chooseExampleMode('append')"
            >
              Add example #{{ nextExampleNumber }}
            </button>
            <CardExamples
              :key="JSON.stringify([effectiveTargetNote.noteId, targetExamples])"
              :examples="targetExamples"
              :busy="sendingToAnki"
              :overwrite-index="exampleMode === 'overwrite' ? overwriteIndex : null"
              :deleting-index="deletingExample"
              @overwrite="chooseOverwrite"
              @delete="deleteTargetExample"
            />
          </div>
        </template>
        <span v-else class="selection-hint">Click on subtitles to select them for Anki</span>
      </div>
      <div class="selection-right">
        <button
          class="selection-btn send-btn"
          :disabled="
            writing ||
            !!targetWarning ||
            !ankiConfigured ||
            !hasSelection ||
            (!effectiveTargetNote && !offlineTarget)
          "
          :title="
            !ankiConfigured
              ? 'Set up Word mining in Settings first'
              : pickedTarget
                ? 'Adds to the card you picked'
                : 'Adds to your newest card'
          "
          @click="sendSelectionToAnki()"
        >
          {{ offlineTarget ? 'Queue word card' : 'Add to word card'
          }}<template v-if="pickedTarget">: {{ pickedTarget.label }}</template
          ><template v-else-if="targetCardPreview">: {{ targetCardPreview }}</template>
        </button>
        <button
          v-if="sentenceConfigured"
          class="selection-btn create-btn"
          :disabled="writing || selectedMessages.size === 0"
          :title="selectedMessages.size === 0 ? 'Needs at least one primary-column subtitle' : ''"
          @click="createSentenceCard"
        >
          Create sentence card
        </button>
        <button
          class="selection-btn clear-btn"
          :disabled="selectedMessages.size === 0 && selectedSecondary.size === 0"
          title="Deselect all subtitle lines (Esc)"
          @click="clearSelection"
        >
          ✕ Deselect all
        </button>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="thumbPreview"
        class="thumb-preview-float"
        :style="{ top: `${thumbPreview.top}px`, left: `${thumbPreview.left}px` }"
      >
        <img :src="thumbPreview.src" alt="Screenshot preview" />
      </div>
    </Teleport>

    <Teleport to="body">
      <div v-if="showSettings" class="settings-page" role="dialog" aria-label="Settings">
        <header class="settings-page-header">
          <h2>Settings</h2>
          <span v-if="!settingsValid" class="subtle"
            >Word mining needs at least one field to update.</span
          >
          <div class="settings-page-actions">
            <button class="btn ghost" title="Discard changes (Esc)" @click="cancelSettings">
              Cancel
            </button>
            <button class="btn primary" :disabled="!settingsValid" @click="saveSettings">
              Save
            </button>
          </div>
        </header>

        <div class="settings-page-main">
          <nav class="settings-nav" aria-label="Settings sections">
            <button
              v-for="tab in settingsTabs"
              :key="tab.id"
              type="button"
              class="settings-nav-item"
              :class="{ active: settingsTab === tab.id }"
              :aria-current="settingsTab === tab.id ? 'page' : undefined"
              @click="selectSettingsTab(tab.id)"
            >
              {{ tab.label }}
              <span
                v-if="tab.id === 'connection' && connectionStatus === 'error'"
                class="nav-dot error"
                title="Can't reach AnkiConnect"
              ></span>
              <span
                v-else-if="tab.id === 'connection' && connectionStatus === 'connected'"
                class="nav-dot ok"
                title="Connected to Anki"
              ></span>
              <span
                v-else-if="tab.id === 'word' && !settingsValid"
                class="nav-dot warn"
                title="Word mining needs at least one field to update"
              ></span>
            </button>
          </nav>

          <div ref="settingsScrollEl" class="settings-page-scroll">
            <div class="settings-page-grid">
              <section v-show="settingsTab === 'connection'" class="section span-full">
                <div class="section-header">
                  <h3>Setup checklist</h3>
                </div>
                <fieldset class="card-style">
                  <legend>Card style for the next installation</legend>
                  <label
                    >Accent
                    <input
                      type="color"
                      :value="localStyle.accent || '#d9480f'"
                      @input="localStyle.accent = ($event.target as HTMLInputElement).value"
                  /></label>
                  <label
                    >Base font (px)
                    <input v-model.number="localStyle.fontSize" type="number" min="12" max="36"
                  /></label>
                  <label
                    ><input v-model="localStyle.showExamples" type="checkbox" /> Examples on word
                    fronts</label
                  >
                  <button
                    type="button"
                    class="btn"
                    @click="localStyle = { ...defaultSettings.cardStyle }"
                  >
                    Defaults
                  </button>
                  <button type="button" class="btn" :disabled="writing" @click="installNoteTypes">
                    Install / update styles
                  </button>
                  <small
                    :style="{
                      color: localStyle.accent || '#ff922b',
                      fontSize: localStyle.fontSize + 'px',
                    }"
                    >Example · 例文</small
                  >
                </fieldset>
                <SetupChecklist
                  :mpv-status="ws.status.value"
                  :mpv-ports="ws.connectedPorts.value"
                  :configured-ports="settings.connection.ports"
                  :anki-status="connectionStatus"
                  :anki-error="connectionError"
                  :server-info="serverInfo"
                  :page-version="PAGE_VERSION"
                  :model-names="modelNames"
                  :bundled-note-types="SUBMINER_NOTE_TYPES"
                  :installed-style-versions="installedStyleVersions"
                  :bundled-style-version="STYLE_VERSION"
                  :installing-note-types="installingNoteTypes"
                  :check-for-updates="settings.connection.checkForUpdates"
                  :latest-release="latestRelease"
                  :update-error="updateError"
                  :checking-updates="checkingUpdates"
                  :installed-version="installedVersion"
                  :update-phase="updatePhase"
                  :update-message="updateMessage"
                  @test-anki="testConnection"
                  @install-note-types="installNoteTypes"
                  @check-updates="checkForUpdates(true)"
                  @update="updateNow"
                />
              </section>

              <section v-show="settingsTab === 'connection'" class="section span-half">
                <div class="section-header">
                  <h3>MPV Connection</h3>
                  <button class="btn ghost inline" @click="resetLocalConnectionDefaults">
                    Reset to defaults
                  </button>
                </div>
                <div class="form-grid">
                  <label class="form-group">
                    <span>Host IP</span>
                    <input v-model="localConnection.host" type="text" placeholder="127.0.0.1" />
                  </label>
                  <label class="form-group">
                    <span>Ports (comma separated)</span>
                    <input
                      :value="localPortInput"
                      type="text"
                      placeholder="61777, 61778"
                      @input="(e) => updateLocalPorts((e.target as HTMLInputElement).value)"
                    />
                  </label>
                  <label class="toggle-label" style="grid-column: 1 / -1">
                    <input v-model="localConnection.checkForUpdates" type="checkbox" />
                    Check for updates (asks GitHub once a day)
                  </label>
                </div>
              </section>

              <section v-show="settingsTab === 'connection'" class="section span-half">
                <div class="section-header">
                  <h3>AnkiConnect</h3>
                  <button
                    class="btn"
                    :class="{ muted: connectionStatus === 'testing' }"
                    :disabled="connectionStatus === 'testing'"
                    @click="testConnection"
                  >
                    {{ connectionStatus === 'testing' ? 'Testing…' : 'Test connection' }}
                  </button>
                </div>

                <div class="connection-row">
                  <span v-if="connectionStatus === 'connected'" class="status-pill success"
                    >✓ Connected (v{{ ankiVersion }})</span
                  >
                  <span
                    v-else-if="connectionStatus === 'error'"
                    class="status-pill error"
                    :title="connectionError ?? ''"
                    >✗ {{ connectionError }}</span
                  >
                  <span v-else class="status-pill">Not tested</span>
                </div>
                <p class="hint">AnkiConnect must be installed and reachable on port 8765.</p>
              </section>

              <section v-show="settingsTab === 'word'" class="section span-full">
                <div class="section-header">
                  <h3>Word mining</h3>
                  <span v-if="connectionStatus !== 'connected'" class="subtle"
                    >Connect first to load models</span
                  >
                </div>

                <div v-if="connectionStatus !== 'connected'" class="muted-box">
                  Connect to Anki to configure word cards.
                </div>
                <div v-else class="word-layout">
                  <div class="form-grid">
                    <p class="hint" style="grid-column: 1 / -1">
                      Adds the selected subtitles to your most recently created Yomitan card, or to
                      any card you pick from the selection bar.
                    </p>

                    <NoteTypeSuggestion
                      name="Subminer Word"
                      :docs-url="NOTE_TYPE_DOCS['Subminer Word'] ?? ''"
                      docs-label="fields and Yomitan setup"
                      :installed="modelNames.includes('Subminer Word')"
                      :style-version="installedStyleVersions['Subminer Word']"
                      :bundled-style-version="STYLE_VERSION"
                      :selected="localSettings.word.noteType === 'Subminer Word'"
                      :installing="installingNoteTypes"
                      @install="installNoteTypes"
                      @use="onCardModelChange('word', 'Subminer Word')"
                    />

                    <div class="form-row-2">
                      <label class="form-group">
                        <span>Note type</span>
                        <select
                          :value="localSettings.word.noteType"
                          @change="
                            (e) => onCardModelChange('word', (e.target as HTMLSelectElement).value)
                          "
                        >
                          <option value="">Select a note type…</option>
                          <option v-for="model in modelNames" :key="model" :value="model">
                            {{ model }}
                          </option>
                        </select>
                      </label>

                      <label class="form-group">
                        <span>Deck</span>
                        <select
                          :value="localSettings.word.deck"
                          @change="
                            (e) =>
                              onCardChange('word', 'deck', (e.target as HTMLSelectElement).value)
                          "
                        >
                          <option value="">Any deck</option>
                          <option v-for="deck in deckNamesList" :key="deck" :value="deck">
                            {{ deck }}
                          </option>
                        </select>
                        <small class="field-hint"
                          >The deck Yomitan adds cards to. Cards are picked from here.</small
                        >
                      </label>
                    </div>

                    <template v-if="localSettings.word.noteType">
                      <div class="auto-map-row">
                        <button
                          class="btn ghost inline"
                          type="button"
                          @click="autoMapFields('word')"
                        >
                          Auto-detect fields
                        </button>
                      </div>
                      <FieldSelect
                        v-for="row in wordFieldRows"
                        :key="row.key"
                        :label="row.label"
                        :model-value="localSettings.word[row.key]"
                        :options="fieldsFor(localSettings.word.noteType)"
                        :empty-label="row.emptyLabel"
                        :hint="row.hint"
                        @update:model-value="(v: string) => onCardChange('word', row.key, v)"
                      />

                      <label class="form-group">
                        <span>Max card age (minutes)</span>
                        <input
                          type="number"
                          min="0"
                          step="0.1"
                          :value="localSettings.word.maxCardAgeMinutes"
                          @input="
                            (e) =>
                              onCardChange(
                                'word',
                                'maxCardAgeMinutes',
                                parseFloat((e.target as HTMLInputElement).value) || 0,
                              )
                          "
                        />
                        <small class="field-hint"
                          >Prevent adding to cards older than this (0 for no limit).</small
                        >
                      </label>

                      <label class="form-group">
                        <span>Tags</span>
                        <input
                          type="text"
                          :value="wordTagsInput"
                          placeholder="mpv-subtitleminer"
                          @input="
                            (e) => updateCardTags('word', (e.target as HTMLInputElement).value)
                          "
                        />
                        <small class="field-hint"
                          >Space-separated tags added to word cards (leave blank for none).</small
                        >
                      </label>
                    </template>
                    <div v-if="loadingModels" class="muted-box">Loading note types…</div>
                    <div v-else-if="modelsError" class="error-text">{{ modelsError }}</div>
                  </div>
                  <aside v-if="localSettings.word.noteType" class="word-side">
                    <details open class="note-preview-wrap">
                      <summary>Yomitan setup</summary>
                      <YomitanFieldGuide
                        :note-type="localSettings.word.noteType"
                        :fields="fieldsFor(localSettings.word.noteType)"
                        :app-fields="wordAppFields"
                        :shared-field="localSettings.word.sentenceField"
                      />
                    </details>

                    <details open class="note-preview-wrap">
                      <summary>Card preview</summary>
                      <div class="preview-source">
                        <span v-if="wordPreviewBaseLoading">Looking for a card to preview…</span>
                        <span v-else-if="wordPreviewBaseNote"
                          >Showing your newest {{ localSettings.word.noteType }} card with example
                          subtitle data in the mapped fields.</span
                        >
                        <span v-else
                          >No {{ localSettings.word.noteType }} cards yet, so Yomitan's fields show
                          sample data. Make a card with Yomitan, then refresh.</span
                        >
                        <button
                          class="btn ghost inline"
                          type="button"
                          :disabled="wordPreviewBaseLoading"
                          @click="loadWordPreviewBaseNote"
                        >
                          Refresh
                        </button>
                      </div>
                      <NotePreview
                        :note-type="localSettings.word.noteType"
                        :fields="wordPreviewFields"
                        :mapped-fields="wordPreviewMapped"
                        :tags="wordPreviewBaseNote?.tags ?? localSettings.word.tags"
                      />
                    </details>
                  </aside>
                </div>
              </section>

              <section v-show="settingsTab === 'sentence'" class="section span-full">
                <div class="section-header">
                  <h3>Sentence mining</h3>
                  <span v-if="connectionStatus !== 'connected'" class="subtle"
                    >Connect first to load decks</span
                  >
                </div>

                <div v-if="connectionStatus !== 'connected'" class="muted-box">
                  Connect to Anki to configure sentence cards.
                </div>
                <div v-else class="form-grid">
                  <p class="hint" style="grid-column: 1 / -1">
                    Creates a brand-new card from the selected subtitles (no Yomitan card needed).
                  </p>

                  <NoteTypeSuggestion
                    name="Subminer Sentence"
                    :docs-url="NOTE_TYPE_DOCS['Subminer Sentence'] ?? ''"
                    docs-label="its fields"
                    :installed="modelNames.includes('Subminer Sentence')"
                    :style-version="installedStyleVersions['Subminer Sentence']"
                    :bundled-style-version="STYLE_VERSION"
                    :selected="localSettings.sentence.noteType === 'Subminer Sentence'"
                    :installing="installingNoteTypes"
                    @install="installNoteTypes"
                    @use="onCardModelChange('sentence', 'Subminer Sentence')"
                  />

                  <div class="form-row-2">
                    <label class="form-group">
                      <span>Deck</span>
                      <select
                        :value="localSettings.sentence.deck"
                        @change="
                          (e) =>
                            onCardChange('sentence', 'deck', (e.target as HTMLSelectElement).value)
                        "
                      >
                        <option value="">Select a deck…</option>
                        <option v-for="deck in deckNamesList" :key="deck" :value="deck">
                          {{ deck }}
                        </option>
                      </select>
                    </label>

                    <label class="form-group">
                      <span>Note type</span>
                      <select
                        :value="localSettings.sentence.noteType"
                        @change="
                          (e) =>
                            onCardModelChange('sentence', (e.target as HTMLSelectElement).value)
                        "
                      >
                        <option value="">Select a note type…</option>
                        <option v-for="model in modelNames" :key="model" :value="model">
                          {{ model }}
                        </option>
                      </select>
                    </label>
                  </div>

                  <template v-if="localSettings.sentence.noteType">
                    <div class="auto-map-row">
                      <button
                        class="btn ghost inline"
                        type="button"
                        @click="autoMapFields('sentence')"
                      >
                        Auto-detect fields
                      </button>
                    </div>
                    <FieldSelect
                      v-for="row in sentenceFieldRows"
                      :key="row.key"
                      :label="row.label"
                      :model-value="localSettings.sentence[row.key]"
                      :options="fieldsFor(localSettings.sentence.noteType)"
                      :empty-label="row.emptyLabel"
                      :hint="row.hint"
                      @update:model-value="(v: string) => onCardChange('sentence', row.key, v)"
                    />

                    <label class="form-group">
                      <span>Tags</span>
                      <input
                        type="text"
                        :value="sentenceTagsInput"
                        placeholder="mpv-subtitleminer"
                        @input="
                          (e) => updateCardTags('sentence', (e.target as HTMLInputElement).value)
                        "
                      />
                      <small class="field-hint"
                        >Space-separated tags added to sentence cards (leave blank for none).</small
                      >
                    </label>
                  </template>
                  <div v-if="loadingModels" class="muted-box">Loading decks and note types…</div>
                  <div v-else-if="modelsError" class="error-text">{{ modelsError }}</div>
                </div>
              </section>

              <section v-show="settingsTab === 'display'" class="section span-half">
                <div class="section-header">
                  <h3>Display</h3>
                </div>
                <div class="form-grid">
                  <label class="form-group">
                    <span>Primary font size ({{ localDisplay.subtitleFontSize }}%)</span>
                    <input
                      type="range"
                      min="70"
                      max="200"
                      step="5"
                      :value="localDisplay.subtitleFontSize"
                      class="range-input"
                      @input="
                        (e) =>
                          (localDisplay.subtitleFontSize = parseInt(
                            (e.target as HTMLInputElement).value,
                          ))
                      "
                    />
                    <div class="range-labels">
                      <span>70%</span>
                      <span>200%</span>
                    </div>
                  </label>
                  <label class="form-group">
                    <span>Secondary font size ({{ localDisplay.secondaryFontSize }}%)</span>
                    <input
                      type="range"
                      min="70"
                      max="200"
                      step="5"
                      :value="localDisplay.secondaryFontSize"
                      class="range-input"
                      @input="
                        (e) =>
                          (localDisplay.secondaryFontSize = parseInt(
                            (e.target as HTMLInputElement).value,
                          ))
                      "
                    />
                    <div class="range-labels">
                      <span>70%</span>
                      <span>200%</span>
                    </div>
                  </label>
                  <label class="form-group">
                    <span>Timeline zoom</span>
                    <input
                      type="range"
                      :min="PPS_MIN"
                      :max="PPS_MAX"
                      step="5"
                      :value="localDisplay.timelineZoom"
                      class="range-input"
                      @input="
                        (e) =>
                          (localDisplay.timelineZoom = parseInt(
                            (e.target as HTMLInputElement).value,
                          ))
                      "
                    />
                    <div class="range-labels">
                      <span>Out</span>
                      <span>In</span>
                    </div>
                  </label>
                </div>
              </section>

              <section v-show="settingsTab === 'display'" class="section span-half">
                <div class="section-header">
                  <h3>Text processing</h3>
                </div>
                <div class="form-grid">
                  <label class="form-group" style="grid-column: 1 / -1">
                    <span class="label-with-toggle">
                      <label class="toggle-label">
                        <input
                          type="checkbox"
                          :checked="localDisplay.sentenceCleanRegexEnabled"
                          @change="
                            (e) =>
                              (localDisplay.sentenceCleanRegexEnabled = (
                                e.target as HTMLInputElement
                              ).checked)
                          "
                        />
                      </label>
                      Primary clean regex
                    </span>
                    <input
                      type="text"
                      :value="localDisplay.sentenceCleanRegex"
                      :disabled="!localDisplay.sentenceCleanRegexEnabled"
                      placeholder="e.g. ^\w[\w ]+:\s+ to strip speaker names"
                      @input="
                        (e) =>
                          (localDisplay.sentenceCleanRegex = (e.target as HTMLInputElement).value)
                      "
                    />
                    <small class="field-hint"
                      >Applied to primary subtitle text. Matches are stripped. Affects display and
                      Anki export.</small
                    >
                  </label>
                  <label class="form-group" style="grid-column: 1 / -1">
                    <span class="label-with-toggle">
                      <label class="toggle-label">
                        <input
                          type="checkbox"
                          :checked="localDisplay.secondaryCleanRegexEnabled"
                          @change="
                            (e) =>
                              (localDisplay.secondaryCleanRegexEnabled = (
                                e.target as HTMLInputElement
                              ).checked)
                          "
                        />
                      </label>
                      Secondary clean regex
                    </span>
                    <input
                      type="text"
                      :value="localDisplay.secondaryCleanRegex"
                      :disabled="!localDisplay.secondaryCleanRegexEnabled"
                      placeholder="e.g. \(.*?\) to strip bracketed notes"
                      @input="
                        (e) =>
                          (localDisplay.secondaryCleanRegex = (e.target as HTMLInputElement).value)
                      "
                    />
                    <small class="field-hint"
                      >Applied to secondary subtitle text. Matches are stripped. Affects display and
                      Anki export.</small
                    >
                  </label>
                  <label class="form-group" style="grid-column: 1 / -1">
                    <span class="label-with-toggle">
                      <label class="toggle-label">
                        <input
                          type="checkbox"
                          :checked="localDisplay.mediaFilenameRegexEnabled"
                          @change="
                            (e) =>
                              (localDisplay.mediaFilenameRegexEnabled = (
                                e.target as HTMLInputElement
                              ).checked)
                          "
                        />
                      </label>
                      Filename clean regex
                    </span>
                    <input
                      type="text"
                      :value="localDisplay.mediaFilenameRegex"
                      :disabled="!localDisplay.mediaFilenameRegexEnabled"
                      placeholder="Leave empty to use the full filename"
                      @input="
                        (e) =>
                          (localDisplay.mediaFilenameRegex = (e.target as HTMLInputElement).value)
                      "
                    />
                    <small class="field-hint"
                      >Applied globally to the filename (extension removed) to derive the page
                      title. Matches are stripped.</small
                    >
                  </label>
                </div>
              </section>

              <section v-show="settingsTab === 'media'" class="section span-full">
                <div class="section-header">
                  <h3>Media configuration</h3>
                </div>
                <MediaConfiguration
                  v-model="localMedia"
                  :can-preview="selectedMessages.size > 0"
                  :default-settings="defaultSettings"
                  @preview="previewAudio"
                />
              </section>
            </div>
          </div>
        </div>
      </div>
    </Teleport>

    <Teleport to="body">
      <div class="toast-stack">
        <TransitionGroup name="toast">
          <div
            v-for="t in toasts"
            :key="t.id"
            class="toast"
            :data-type="t.type"
            @click="dismissToast(t.id)"
          >
            <span class="icon">{{ toastIcons[t.type] }}</span>
            <span class="message">{{ t.message }}</span>
            <button
              v-if="t.undoId && recent.some((entry) => entry.id === t.undoId)"
              class="btn inline"
              :disabled="writing"
              @click.stop="undo(t.undoId)"
            >
              Undo
            </button>
            <button v-if="t.action" class="btn inline" @click.stop="t.action.onClick">
              {{ t.action.label }}
            </button>
          </div>
        </TransitionGroup>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
  :global(*),
  :global(*::before),
  :global(*::after) {
    box-sizing: border-box;
  }

  :global(body) {
    margin: 0;
    background: #14171c;
    color: #e9edf2;
    font-family:
      'Inter',
      system-ui,
      -apple-system,
      sans-serif;
  }

  :global(a) {
    color: inherit;
  }

  .app {
    height: 100vh;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .topbar {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    padding: 12px 16px;
    background: #1b1f26;
    border-bottom: 1px solid #252b34;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .title {
    font-weight: 700;
    letter-spacing: 0.4px;
  }

  .version {
    margin-left: -4px;
    color: #7c8aa1;
    font-size: 0.8em;
    font-variant-numeric: tabular-nums;
  }

  /* Its own full-width row under the title and buttons. */
  .topbar-now-playing {
    flex-basis: 100%;
  }

  .status {
    display: flex;
    align-items: center;
    gap: 6px;
    text-transform: capitalize;
    color: #a7b4c7;
    font-size: 0.95em;
  }

  .status .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #555;
  }

  .status[data-state='connected'] .dot {
    background: #3ddc97;
  }

  .status[data-state='connecting'] .dot {
    background: #f4c542;
  }

  .status .port {
    color: #7c8aa1;
  }

  .status select.port {
    max-width: min(24vw, 18rem);
    padding: 4px 6px;
    background: #17202f;
    color: #e0e7ef;
    border: 1px solid #475569;
    border-radius: 5px;
    font: inherit;
  }

  .controls {
    margin-left: auto;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .field {
    display: flex;
    align-items: center;
    gap: 6px;
    color: #9aa5b5;
    font-size: 0.9em;
  }

  .input {
    background: #11151b;
    border: 1px solid #2a303a;
    color: #e9edf2;
    padding: 6px 8px;
    border-radius: 6px;
    min-width: 120px;
  }

  .input-group {
    display: flex;
    align-items: center;
    position: relative;
  }

  .input-group input,
  .input-group select {
    width: 100%;
    padding-right: 32px;
    -moz-appearance: textfield;
    appearance: none;
  }

  .input-group input::-webkit-outer-spin-button,
  .input-group input::-webkit-inner-spin-button {
    -webkit-appearance: none;
    appearance: none;
    margin: 0;
  }

  .btn-reset {
    position: absolute;
    right: 4px;
    background: none;
    border: none;
    color: #6c7687;
    cursor: pointer;
    padding: 2px;
    border-radius: 4px;
    font-size: 0.9em;
    line-height: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    opacity: 0;
    pointer-events: none;
    transition:
      opacity 0.2s ease,
      background 0.15s ease;
  }

  .btn-reset.visible {
    opacity: 1;
    pointer-events: auto;
  }

  .btn-reset:hover {
    color: #e9edf2;
    background: #2a313c;
  }

  .btn {
    border: 1px solid #2f3742;
    background: #232934;
    color: #e9edf2;
    padding: 8px 12px;
    border-radius: 6px;
    cursor: pointer;
    transition:
      background 0.15s ease,
      border-color 0.15s ease,
      color 0.15s ease;
  }

  .update-pill {
    margin-left: 10px;
    padding: 2px 9px;
    border-radius: 999px;
    background: rgba(61, 220, 151, 0.14);
    color: #3ddc97;
    font-size: 0.8em;
    text-decoration: none;
    white-space: nowrap;
  }

  button.update-pill {
    border: none;
    font: inherit;
    font-size: 0.8em;
    cursor: pointer;
  }

  button.update-pill:disabled {
    cursor: default;
    opacity: 0.75;
  }

  .update-pill:hover:not(:disabled) {
    background: rgba(61, 220, 151, 0.24);
  }

  .btn.play-pause {
    min-width: 6.5em;
    font-variant-numeric: tabular-nums;
  }

  .btn:hover {
    background: #2e3643;
  }

  .btn.ghost {
    background: transparent;
  }

  .btn.primary {
    background: #2d5a3d;
    border-color: #3b6f4e;
  }

  .btn.primary:hover {
    background: #38764c;
  }

  .btn.inline {
    padding: 4px 8px;
    font-size: 0.85em;
  }

  .btn.muted {
    opacity: 0.7;
    cursor: wait;
  }

  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .icon-btn {
    border: none;
    background: none;
    color: #aeb6c5;
    cursor: pointer;
    font-size: 1.4rem;
    padding: 4px;
    border-radius: 4px;
  }

  .icon-btn:hover {
    background: #2a313c;
    color: #fff;
  }

  .main {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0;
    padding-bottom: calc(var(--selection-bar-height, 72px) + 16px);
  }

  .empty {
    color: #6c7687;
    padding: 16px;
    font-size: 1.05em;
  }

  /* ── two-column vertical timeline ─────────────────────────────── */
  .timeline {
    position: relative;
  }

  /* Header + filter chip row share one sticky wrapper so both stay pinned together while the
     timeline body scrolls (two separate sticky siblings would overlap at top: 0). */
  /* Above the timeline body's hovered blocks (z-index 5) and the divider (7) so the pinned
     header/filter always stays on top of subtitles scrolling under it. */
  .tl-sticky {
    position: sticky;
    top: 0;
    z-index: 10;
  }

  .tl-head {
    position: relative;
    display: flex;
    background: #1b1f26;
    border-bottom: 1px solid #252b34;
    font-size: 0.76em;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #7c8aa1;
  }

  .tl-filter {
    display: flex;
    align-items: flex-start;
    background: #15191f;
    border-bottom: 1px solid #252b34;
  }

  /* Collapse toggle occupies the 56px gutter slot so the columns still line up with the lanes. */
  .tl-filter-toggle {
    flex: none;
    width: 56px;
    align-self: stretch;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    background: transparent;
    border: none;
    color: #7c8aa1;
    cursor: pointer;
  }
  .tl-filter-toggle:hover {
    color: #e9edf2;
  }
  .tl-filter-toggle .chev {
    transition: transform 0.15s ease;
  }
  .tl-filter.collapsed .tl-filter-toggle .chev {
    transform: rotate(-90deg);
  }

  .tl-filter-summary {
    flex: 1;
    align-self: stretch;
    text-align: left;
    padding: 7px 0;
    background: transparent;
    border: none;
    color: #5f6b7d;
    font: inherit;
    font-size: 0.72em;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    cursor: pointer;
  }
  .tl-filter-summary:hover {
    color: #a7b4c7;
  }
  .tl-filter-active {
    color: #5a9aca;
    letter-spacing: 0;
  }

  .tl-filter-col {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 5px;
    padding: 6px 10px 7px 14px;
    min-width: 0;
  }

  /* One row per axis (Style row, Name row); chips wrap within the row. */
  .tl-filter-group {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 5px;
    min-width: 0;
  }

  /* Match the lane/header geometry exactly (calc width for primary, fill for secondary) so
     each column's chips sit under their column. */
  .tl-filter-col.primary {
    flex: none;
    width: calc((100% - 56px) * var(--primary-frac, 0.5));
  }

  .tl-filter-col.secondary {
    flex: 1 1 0;
  }

  .tl-filter-col + .tl-filter-col {
    border-left: 1px solid #252b34;
  }

  .tl-filter-label {
    flex: none;
    /* fixed width so the Style: and Name: rows line their chips up at the same x */
    min-width: 3.4em;
    font-size: 0.66em;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: #5f6b7d;
  }

  .tl-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 16ch;
    padding: 2px 7px;
    border: 1px solid #2f3742;
    border-radius: 11px;
    background: #232934;
    color: #c4cedd;
    font: inherit;
    font-size: 0.74em;
    line-height: 1.4;
    cursor: pointer;
    transition:
      background 0.13s ease,
      border-color 0.13s ease,
      color 0.13s ease,
      opacity 0.13s ease;
  }

  .tl-chip:hover {
    background: #2e3643;
    border-color: #3a4350;
    color: #eef2f7;
  }

  /* Reverse preview: chip lit up because its matching block is being hovered. */
  .tl-chip.hot {
    background: #2e3643;
    border-color: #aeb9c9;
    color: #eef2f7;
    box-shadow: 0 0 0 1px rgba(174, 185, 201, 0.4);
  }

  .tl-chip-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tl-chip-count {
    flex: none;
    font-variant-numeric: tabular-nums;
    font-size: 0.92em;
    color: #7c8aa1;
  }

  /* Hidden (filtered-out) value: dimmed + struck so it reads as "off". */
  .tl-chip.off {
    background: #1a1e25;
    border-color: #272d37;
    color: #616c7d;
    opacity: 0.75;
  }
  .tl-chip.off .tl-chip-text {
    text-decoration: line-through;
  }
  .tl-chip.off .tl-chip-count {
    color: #4d5664;
  }

  .tl-chip.show-all {
    border-style: dashed;
    border-radius: 6px;
    color: #8c97a8;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    font-size: 0.66em;
  }

  .tl-head-gutter {
    flex: none;
    width: 56px;
    padding: 9px 0 9px 10px;
  }

  .tl-head-col {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 10px 5px 14px;
    min-width: 0;
  }

  /* Header columns must use the SAME geometry as the lanes/divider below (which position by
     calc((100% - 56px) * frac)), not flex proportions: each column's fixed padding + the 1px
     inter-column border don't scale with the fraction, so a flex split only lines up near
     frac=0.5 and drifts ~15px at the extremes. Give primary the exact calc width and let
     secondary fill the rest; box-sizing:border-box keeps padding/border inside the box. */
  .tl-head-col.primary {
    flex: none;
    width: calc((100% - 56px) * var(--primary-frac, 0.5));
  }

  .tl-head-col.secondary {
    flex: 1 1 0;
  }

  .tl-head-col + .tl-head-col {
    border-left: 1px solid #252b34;
  }

  .tl-head-toggle {
    border: 1px solid #2f3742;
    background: #232934;
    color: #a7b4c7;
    font: inherit;
    text-transform: inherit;
    letter-spacing: inherit;
    padding: 3px 9px;
    border-radius: 5px;
    cursor: pointer;
    transition:
      background 0.15s ease,
      color 0.15s ease;
  }

  .tl-head-toggle:hover {
    background: #2e3643;
    color: #e9edf2;
  }

  .tl-body {
    position: relative;
  }

  /* Time ruler: labelled major ticks and short minor marks along the gutter's right edge. */
  .tl-gutter {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 56px;
    background: #0f1216;
    border-right: 1px solid #4a5466;
  }

  .tl-gutter.scrubbable {
    cursor: ns-resize;
    touch-action: none;
    user-select: none;
  }

  .tl-tick {
    position: absolute;
    right: 0;
    width: 12px;
    border-top: 1px solid #8a95a8;
  }

  .tl-tick.minor {
    width: 5px;
    border-top-color: #4f596b;
  }

  .tl-tick-label {
    position: absolute;
    right: 15px;
    top: 0;
    transform: translateY(-50%);
    color: #c3ccd9;
    font-size: 0.72em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  /* Across both columns at each labelled tick, behind the (opaque) subtitle blocks. */
  .tl-gridline {
    position: absolute;
    left: 56px;
    right: 0;
    border-top: 1px solid rgba(255, 255, 255, 0.07);
    pointer-events: none;
  }

  /* collapsed-gap marker (a deliberate break in the time axis), centered within the
     primary column to match .tl-lane.primary geometry */
  .tl-gap {
    position: absolute;
    left: 56px;
    width: calc((100% - 56px) * var(--primary-frac, 0.5));
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #8590a1;
    font-size: 0.72em;
    letter-spacing: 0.05em;
  }

  .tl-gap::before,
  .tl-gap::after {
    content: '';
    flex: 1;
    border-top: 1px dashed #465061;
    margin: 0 12px;
  }

  .tl-gap-label {
    background: #14171c;
    padding: 0 4px;
    font-variant-numeric: tabular-nums;
  }

  .tl-lane {
    position: absolute;
    top: 0;
    bottom: 0;
  }

  .tl-lane.primary {
    left: 56px;
    width: calc((100% - 56px) * var(--primary-frac, 0.5));
    border-right: 1px solid #3a4352;
  }

  .tl-lane.secondary {
    left: calc(56px + (100% - 56px) * var(--primary-frac, 0.5));
    right: 0;
  }

  /* Draggable boundary in the header row, sitting at the column split (aligned with the lane
     border below it). Spans the header height only. Hidden when secondary is collapsed. */
  .tl-divider {
    position: absolute;
    top: 0;
    bottom: 0;
    left: calc(56px + (100% - 56px) * var(--primary-frac, 0.5));
    width: 11px;
    transform: translateX(-50%);
    z-index: 7;
    cursor: col-resize;
    touch-action: none;
  }

  .tl-divider::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 50%;
    width: 2px;
    transform: translateX(-50%);
    background: transparent;
    transition: background 0.15s ease;
  }

  .tl-divider:hover::before,
  .tl-divider.dragging::before {
    background: #5a9aca;
  }

  .timeline.hide-secondary .tl-divider {
    display: none;
  }

  /* secondary column hidden: primary lane spans the full width */
  .timeline.hide-secondary .tl-head-col.secondary,
  .timeline.hide-secondary .tl-filter-col.secondary,
  .timeline.hide-secondary .tl-lane.secondary {
    display: none;
  }

  /* With the secondary col gone, drop the fixed calc width and let primary fill the row
     (otherwise the "+ Secondary" button is stranded mid-row at the old split). */
  .timeline.hide-secondary .tl-head-col.primary,
  .timeline.hide-secondary .tl-filter-col.primary {
    flex: 1 1 auto;
    width: auto;
  }

  .timeline.hide-secondary .tl-lane.primary,
  .timeline.hide-secondary .tl-gap {
    width: auto;
    right: 0;
    border-right: none;
  }

  .tl-block {
    position: absolute;
    left: 8px;
    right: 8px;
    /* time-proportional height as a variable so :hover can override it to fit the text */
    height: var(--tl-h);
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 7px 9px;
    border: 1px solid #3a4352;
    border-radius: 8px;
    background: #1f242d;
    cursor: pointer;
    overflow: hidden;
    transition:
      background 0.15s ease,
      border-color 0.15s ease,
      box-shadow 0.12s ease,
      opacity 0.12s ease,
      left 0.12s ease,
      width 0.12s ease;
  }

  /* Calendar-style overlap: --left/--width are fractions of the lane's inner width (the
     column was sized by its text amount). 16px = the 8px lane margins, 3px = inter-column gap.
     Setting left+width means base `right: 8px` is ignored. */
  .tl-block.cal {
    left: calc(8px + (100% - 16px) * var(--left, 0));
    width: calc((100% - 16px) * var(--width, 1) - 3px);
  }

  .tl-block.sel {
    /* opaque equivalent of rgba(90,154,202,0.15) over the #1f242d base; a translucent fill
       lets overlapping (absolutely-positioned) blocks show through and looks transparent */
    background: #24313f;
    border-color: #5a9aca;
  }

  .tl-block.sel::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 3px;
    background: #5a9aca;
  }

  .tl-block.secondary.sel {
    /* opaque equivalent of rgba(61,220,151,0.13) over the #1f242d base */
    background: #1f3835;
    border-color: #3ddc97;
  }

  .tl-block.secondary.sel::before {
    background: #3ddc97;
  }

  /* Secondary lines auto-included with the primary selection: a lighter, dashed version
     of the selected look, so they read as "will be used" without being clicked. */
  .tl-block.secondary.auto {
    border-style: dashed;
    border-color: #3ddc97;
  }

  /* Chip-hover preview: matching blocks light up, the rest of that track recedes. Placed
     after .sel so the highlight ring wins over the selection ring while previewing. */
  .tl-block.hl {
    border-color: #aeb9c9;
    box-shadow:
      0 0 0 2px rgba(174, 185, 201, 0.45),
      0 4px 16px rgba(0, 0, 0, 0.5);
    z-index: 4;
  }
  .tl-block.dim {
    opacity: 0.3;
  }

  /* On hover the block grows to show its full text (and overlays neighbours below). Placed
     after the .sel rules so the opaque background wins; selection stays shown via the border
     and the left accent bar. */
  .tl-block:hover {
    height: auto;
    min-height: var(--tl-h);
    overflow: visible;
    z-index: 5;
    background: #262d38;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
  }

  /* Hovering a calendar-column block expands it to the full lane width and to the front, so a
     narrow overlap column is comfortably readable. Higher specificity than .tl-block.cal. */
  .tl-block.cal:hover {
    left: 8px;
    right: 8px;
    width: auto;
    z-index: 6;
  }

  .tl-text {
    flex: 1 1 auto;
    min-width: 0;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .tl-block.secondary .tl-text {
    color: #d3dbe7;
  }

  .tl-actions {
    display: none;
    flex: none;
    gap: 2px;
  }

  .tl-block:hover .tl-actions,
  .tl-block.sel .tl-actions {
    display: flex;
  }

  .icon-btn.compact {
    width: 26px;
    height: 26px;
    padding: 4px;
    border-radius: 6px;
  }

  .icon-btn.compact svg {
    width: 16px;
    height: 16px;
  }

  .selection-sub {
    color: #76849a;
    font-weight: 400;
    font-size: 0.9em;
  }

  .selection-gap {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex: none;
    color: #e0b25c;
    background: #2a2416;
    border: 1px solid #5a4a26;
    border-radius: 6px;
    padding: 3px 4px 3px 9px;
    font-size: 0.85em;
    white-space: nowrap;
  }

  .selection-gap-fix {
    background: #3a2f1c;
    border: 1px solid #6b5730;
    color: #f0c674;
    border-radius: 4px;
    padding: 2px 8px;
    font-size: 0.95em;
    cursor: pointer;
  }

  .selection-gap-fix:hover {
    border-color: #e0b25c;
  }

  .thumb-preview-float {
    position: fixed;
    z-index: 40;
    background: #0f1318;
    border: 1px solid #1f252e;
    border-radius: 8px;
    padding: 8px;
    box-shadow: 0 10px 32px rgba(0, 0, 0, 0.5);
    pointer-events: none;
  }

  .thumb-preview-float img {
    display: block;
    max-width: 420px;
    max-height: 240px;
    border-radius: 4px;
  }

  .icon-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .icon-btn {
    width: 40px;
    height: 40px;
    padding: 8px;
    background: transparent;
    border: none;
    border-radius: 8px;
    color: #7b8696;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.15s ease;
  }

  .icon-btn:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #fff;
  }

  .icon-btn.active {
    color: #5a9aca;
  }

  .icon-btn.loading {
    opacity: 0.4;
    cursor: wait;
  }

  .icon-btn svg {
    width: 22px;
    height: 22px;
  }

  .selection-bar {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px;
    background: rgba(16, 20, 26, 0.96);
    border-top: 1px solid #273041;
    backdrop-filter: blur(8px);
    /* Above everything in the timeline (hovered blocks grow over their neighbours at 5-6,
       the playhead is at 8), so nothing spills over the bar; below the settings page (30),
       screenshot preview (40) and toasts (60). */
    z-index: 20;
  }

  .selection-bar.inactive {
    opacity: 0.8;
  }

  .selection-left {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: 1;
    min-width: 0;
  }

  .selection-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .selection-hint {
    color: #76849a;
    font-size: 0.95em;
    font-style: italic;
  }

  .selection-count {
    font-weight: 600;
  }

  .target-card {
    font-size: 0.95em;
    color: #8ab4d4;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .target-card.error {
    color: #c9a054;
    white-space: normal;
  }

  .target-card.error a {
    color: #e9edf2;
  }

  .mode-toggle {
    display: inline-flex;
    flex: none;
    border: 1px solid #2a303a;
    border-radius: 6px;
  }

  /* No overflow: hidden here, so the examples menu can open outside the group. */
  .mode-toggle > button:first-child {
    border-radius: 5px 0 0 5px;
  }

  .mode-toggle button {
    background: #161b22;
    color: #7e8898;
    border: none;
    padding: 5px 10px;
    font-size: 0.85em;
    cursor: pointer;
    white-space: nowrap;
  }

  .mode-toggle button + button {
    border-left: 1px solid #2a303a;
  }

  .mode-toggle button.active {
    background: #1f3835;
    color: #3ddc97;
  }

  .selection-btn {
    padding: 10px 14px;
    border: none;
    border-radius: 6px;
    cursor: pointer;
    font-size: 0.95em;
    line-height: 1.2;
    color: #e9edf2;
  }

  .selection-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .selection-btn.send-btn {
    background: #2d5a3d;
  }

  .selection-btn.send-btn:hover {
    background: #38764c;
  }

  .selection-btn.create-btn {
    background: #2d456a;
  }

  .selection-btn.create-btn:hover {
    background: #365689;
  }

  .selection-btn.clear-btn {
    background: #343a45;
  }

  .selection-btn.clear-btn:hover {
    background: #3e4552;
  }

  /* ── Full-window settings page ── */
  .settings-page {
    position: fixed;
    inset: 0;
    z-index: 30;
    background: #0b0e12;
    display: flex;
    flex-direction: column;
  }

  .settings-page-header {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 12px 24px;
    border-bottom: 1px solid #1f252e;
    background: #12171e;
    flex: none;
  }

  .settings-page-header h2 {
    margin: 0;
  }

  .settings-page-header .subtle {
    color: #c9a054;
    font-size: 0.9em;
  }

  .settings-page-actions {
    margin-left: auto;
    display: flex;
    gap: 8px;
  }

  /* Left navigation + the selected section group. */
  .settings-page-main {
    flex: 1;
    min-height: 0;
    display: flex;
  }

  .settings-nav {
    flex: none;
    width: 210px;
    padding: 14px 10px;
    border-right: 1px solid #1f252e;
    background: #0f1318;
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow-y: auto;
  }

  .settings-nav-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 9px 12px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: #9aa4b2;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .settings-nav-item:hover {
    background: #1a2028;
    color: #e9edf2;
  }

  .settings-nav-item.active {
    background: #1f2731;
    color: #e9edf2;
    box-shadow: inset 3px 0 0 #3ddc97;
  }

  .nav-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex: none;
  }

  .nav-dot.ok {
    background: #3ddc97;
  }

  .nav-dot.error {
    background: #ef4444;
  }

  .nav-dot.warn {
    background: #c9a054;
  }

  .settings-page-scroll {
    flex: 1;
    min-width: 0;
    overflow-y: auto;
  }

  /* Two columns: related small sections (MPV + Anki, Display + Text) sit side by
     side; the rest span the width. */
  .settings-page-grid {
    max-width: 1320px;
    padding: 18px 24px 32px;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
    align-items: start;
  }

  .span-full {
    grid-column: 1 / -1;
  }

  .span-half {
    align-self: stretch;
  }

  /* Word mining: fields on the left, Yomitan guide and card preview pinned beside them. */
  .word-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr);
    gap: 18px;
    align-items: start;
  }

  /* No note type yet (so no guide or preview): the fields use the full width. */
  .word-layout > :only-child {
    grid-column: 1 / -1;
  }

  .word-side {
    position: sticky;
    top: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }

  @media (max-width: 1100px) {
    .word-layout {
      grid-template-columns: minmax(0, 1fr);
    }

    .word-side {
      position: static;
    }
  }

  /* Narrow windows: one column, and the navigation becomes a strip under the header. */
  @media (max-width: 760px) {
    .settings-page-main {
      flex-direction: column;
    }

    .settings-nav {
      width: auto;
      flex-direction: row;
      padding: 6px 10px;
      border-right: none;
      border-bottom: 1px solid #1f252e;
      overflow-x: auto;
    }

    .settings-nav-item {
      white-space: nowrap;
    }

    .settings-nav-item.active {
      box-shadow: inset 0 -2px 0 #3ddc97;
    }

    .settings-page-grid {
      grid-template-columns: minmax(0, 1fr);
      padding: 12px;
    }

    .span-half {
      grid-column: 1 / -1;
    }
  }

  .section {
    background: #0f1318;
    border: 1px solid #1f252d;
    border-radius: 8px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .section h3 {
    margin: 0;
    font-size: 1rem;
    color: #cfd7e3;
  }

  .section .subtle {
    color: #7e8898;
    font-size: 0.9em;
  }

  .connection-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .status-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: 999px;
    background: #1c222c;
    color: #cfd7e3;
    font-size: 0.9em;
  }

  .status-pill.success {
    color: #3ddc97;
    background: rgba(61, 220, 151, 0.12);
  }

  .status-pill.error {
    color: #ef4444;
    background: rgba(239, 68, 68, 0.12);
  }

  .hint {
    margin: 0;
    color: #7e8898;
    font-size: 0.9em;
  }

  .form-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 10px;
  }

  /* Full-width row inside .form-grid for two fields that belong together. */
  .form-row-2 {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    min-width: 0;
  }

  .form-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
    color: #cfd7e3;
    /* A flex item is at least as wide as its content, and a select is as wide
       as its longest option (deck and note-type names get long). */
    min-width: 0;
  }

  .form-group select,
  .form-group input {
    background: #0c0f14;
    border: 1px solid #1f252e;
    color: #e9edf2;
    padding: 8px 10px;
    border-radius: 6px;
    width: 100%;
    min-width: 0;
  }

  .form-group input:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .field-hint {
    color: #7e8898;
    font-size: 0.85em;
  }

  .note-preview-wrap {
    grid-column: 1 / -1;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .auto-map-row {
    grid-column: 1 / -1;
    display: flex;
    justify-content: flex-end;
  }

  .preview-source {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    color: #7e8898;
    font-size: 0.85em;
    margin-bottom: 8px;
  }

  .note-preview-wrap > summary {
    cursor: pointer;
    color: #cfd7e3;
    margin-bottom: 8px;
  }

  .label-with-toggle {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .toggle-label {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.85em;
    color: #7e8898;
    font-weight: normal;
    cursor: pointer;
    user-select: none;
  }

  .muted-box {
    background: #0c0f14;
    border: 1px dashed #2a303b;
    color: #7e8898;
    padding: 10px 12px;
    border-radius: 6px;
  }
  .card-style {
    display: flex;
    gap: 14px;
    align-items: center;
    flex-wrap: wrap;
    border: 1px solid #38404a;
    border-radius: 8px;
    margin-bottom: 14px;
    padding: 14px;
  }
  .card-style input[type='number'] {
    width: 72px;
  }

  .error-text {
    color: #ef4444;
  }

  .recent-list {
    position: absolute;
    right: 16px;
    top: 100%;
    z-index: 55;
    width: min(420px, 80vw);
    max-height: 60vh;
    overflow: auto;
    padding: 12px;
    background: #1b2028;
    border: 1px solid #2c343f;
    border-radius: 8px;
  }
  .recent-list div {
    display: flex;
    gap: 6px;
    align-items: center;
    margin-top: 8px;
  }
  .recent-list span {
    flex: 1;
    overflow-wrap: anywhere;
  }
  .toast-stack {
    position: fixed;
    bottom: 20px;
    right: 20px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    z-index: 60;
    pointer-events: none;
  }

  .toast {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    border-radius: 8px;
    background: #1b2028;
    border: 1px solid #2c343f;
    color: #e9edf2;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.4);
    pointer-events: auto;
    cursor: pointer;
  }

  .toast .icon {
    font-size: 1.1em;
  }

  .toast .message {
    font-size: 0.95em;
  }

  .toast[data-type='success'] {
    border-left: 4px solid #3ddc97;
  }

  .toast[data-type='error'] {
    border-left: 4px solid #ef4444;
  }

  .toast[data-type='warning'] {
    border-left: 4px solid #f4c542;
  }

  .toast[data-type='info'] {
    border-left: 4px solid #5a9aca;
  }

  .toast-enter-active {
    transition: all 0.25s ease-out;
  }

  .toast-leave-active {
    transition: all 0.2s ease-in;
  }

  .toast-enter-from,
  .toast-leave-to {
    opacity: 0;
    transform: translateX(40px);
  }

  .toast-move {
    transition: transform 0.2s ease;
  }

  @media (max-width: 640px) {
    .controls {
      width: 100%;
      justify-content: space-between;
    }

    .toast-stack {
      right: 10px;
      left: 10px;
    }

    .toast {
      width: 100%;
    }
  }
  .field-hint.full-width {
    display: block;
    margin-top: 0.5rem;
    text-align: left;
  }

  .range-input {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 6px;
    border-radius: 3px;
    background: #2a303a;
    outline: none;
    cursor: pointer;
  }

  .range-input::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #5a9aca;
    cursor: pointer;
    transition: background 0.15s ease;
  }

  .range-input::-webkit-slider-thumb:hover {
    background: #7bb3d9;
  }

  .range-input::-moz-range-thumb {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #5a9aca;
    cursor: pointer;
    border: none;
  }

  .range-labels {
    display: flex;
    justify-content: space-between;
    color: #7e8898;
    font-size: 0.8em;
    margin-top: 2px;
  }
</style>
