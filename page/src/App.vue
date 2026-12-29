<script setup lang="ts">
  import TargetCardPicker from './components/TargetCardPicker.vue'
  import CardExamples from './components/CardExamples.vue'
  import EpisodePage from './components/EpisodePage.vue'
  import NowPlaying from './components/NowPlaying.vue'
  import SettingsPage from './components/SettingsPage.vue'
  import SubtitleTimeline from './components/SubtitleTimeline.vue'
  import type { PickedCard } from './types/anki'
  import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
  import { useToast } from './composables/useToast'
  import { useOfflineQueue, type Upload, type Draft } from './composables/useOfflineQueue'
  import { useMined } from './composables/useMined'
  import { useMining } from './composables/useMining'
  import { useWebSocket } from './composables/useWebSocket'
  import { usePageVisible } from './composables/usePageVisible'
  import {
    useMediaStore,
    type AudioParams,
    type ImageParams,
    type MediaKind,
    type MediaSpec,
  } from './composables/useMediaStore'
  import type { MediaPriority } from './composables/useMediaRequests'
  import { useAnkiModels } from './composables/useAnkiModels'
  import { useEpisodeMining } from './composables/useEpisodeMining'
  import { onSelectedTrack, usePlayerSessions } from './composables/usePlayerSessions'
  import { useSelection } from './composables/useSelection'
  import { useSubtitleFilter } from './composables/useSubtitleFilter'
  import { useTranscripts } from './composables/useTranscripts'
  import { findHighlights } from './services/aiHighlights'
  import { aiService } from './services/aiProviders'
  import { checkWords } from './services/aiWordCheck'
  import * as anki from './services/ankiConnect'
  import {
    DestinationConflict,
    MiningCancelled,
    UnknownOutcome,
    commitDraft,
    copySentenceConfig,
    copyWordConfig,
    type CommitContext,
    type NoteStore,
  } from './services/mining'
  import { installSubminerNoteTypes } from './services/noteTypes'
  import { loadSettings, storeSettings, wordCardReady } from './services/settings'
  import { yomitan } from './services/yomitan'
  import {
    compareVersions,
    fetchLatestRelease,
    type LatestRelease,
    type UpdatePhase,
  } from './services/updates'
  import { isJsonObject, type JsonValue } from './types/json'
  import type {
    CardStyle,
    MediaSettings,
    PreviewExample,
    Settings,
    SettingsTab,
  } from './types/settings'
  import type { EncodedMedia, SubtitleMessage, SubtitleTrack } from './types/subtitles'
  import { deleteExample } from './utils/cardExamples'
  import { guessField, wordFieldGuesses } from './utils/fieldMapping'
  import { matchingTranslations, sortByTime } from './utils/selection'
  import {
    asNumber,
    asString,
    parseLoadedTrack,
    parseAvailableTracks,
    parseSubtitleMessage,
  } from './utils/serverMessages'
  import { applyCleanRegex, titleFromMediaPath as titleFromPath } from './utils/text'
  import { formatAge } from './utils/time'
  import { connectionPorts, pickActivePort, servingPort } from './utils/ports'
  import {
    alignmentWarning,
    cardLabel,
    defaultExampleMode,
    escapeHtml,
    fieldGetter,
    noteExamples,
    sameExample,
    sameSentenceConfig,
    sameWordConfig,
    type ExampleMode,
  } from './utils/wordCard'

  const { toasts, toast, toastIcons, dismissToast } = useToast()

  // ── Saved settings ────────────────────────────────────────────────────────────────────
  const loaded = loadSettings()
  const settings = ref<Settings>(loaded.settings)
  // Settings saved before the extra-examples field existed get it guessed once the note
  // type's fields are known.
  let guessExtraExamplesField = loaded.guessExtraExamplesField
  watch(settings, (value) => storeSettings(value), { deep: true })
  if (loaded.keptNewer)
    toast.warning(
      'These settings were saved by a newer version of mpv-subtitleminer. A copy was kept for when you update again.',
    )
  const { restore } = loaded
  if (restore)
    toast.info(
      'An older version of mpv-subtitleminer changed your settings. The ones you had before were kept.',
      {
        duration: 30000,
        action: {
          label: 'Restore',
          onClick: () => {
            settings.value = restore()
            toast.success('Settings restored.')
          },
        },
      },
    )

  const ankiConfigured = computed(() => wordCardReady(settings.value.anki.word))
  const sentenceConfigured = computed(() => {
    const { deck, noteType, primaryField } = settings.value.anki.sentence
    return !!deck && !!noteType && !!primaryField
  })

  // The card settings a write depends on, captured when it starts. Appearance changes made
  // meanwhile don't stop it; a change to where or what it writes does.
  function wordSnapshot() {
    const config = copyWordConfig(settings.value.anki.word)
    return {
      config,
      check: () => {
        if (!sameWordConfig(settings.value.anki.word, config))
          throw new MiningCancelled('Settings changed. Review the selection and try again.')
      },
    }
  }
  function sentenceSnapshot() {
    const config = copySentenceConfig(settings.value.anki.sentence)
    return {
      config,
      check: () => {
        if (!sameSentenceConfig(settings.value.anki.sentence, config))
          throw new MiningCancelled('Settings changed. Review the selection and try again.')
      },
    }
  }

  // ── Anki note types and decks ─────────────────────────────────────────────────────────
  const ankiModels = useAnkiModels(() => {
    const word = settings.value.anki.word
    if (!guessExtraExamplesField || !word.noteType) return
    guessExtraExamplesField = false
    const guess = guessField(
      ankiModels.fieldsFor(word.noteType),
      wordFieldGuesses.extraExamplesField,
    )
    if (guess) settings.value.anki.word.extraExamplesField = guess
  })
  // Check Anki on startup too (not only when Settings opens), so note types, decks and the
  // one-time settings migration are ready before the first card is mined.
  onMounted(() => void ankiModels.test())

  // ── Settings page ─────────────────────────────────────────────────────────────────────
  const showSettings = ref(false)
  const settingsTab = ref<SettingsTab>('connection')
  function openSettings(tab?: SettingsTab) {
    if (tab) settingsTab.value = tab
    showSettings.value = true
  }

  function saveSettings(next: Settings) {
    const mediaSettingsChanged = JSON.stringify(next.media) !== JSON.stringify(settings.value.media)
    settings.value.anki = next.anki
    settings.value.connection = next.connection
    settings.value.media = next.media
    settings.value.cardStyle = next.cardStyle
    settings.value.display = next.display
    if (mediaSettingsChanged) {
      // Also detaches every line's cached screenshot and audio.
      mediaStore.clear('media settings changed')
    }
    showSettings.value = false
    toast.success('Settings saved')
  }

  // ── Setup checklist, update notice and bundled note types ──────────────────────────────
  const PAGE_VERSION = __APP_VERSION__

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
  async function installNoteTypes(style: CardStyle) {
    if (writing.value) return
    installingNoteTypes.value = true
    try {
      const done = await installSubminerNoteTypes({ ...style })
      if (done.length) {
        settings.value.cardStyle = { ...style }
        toast.success(done.join('. '))
      } else toast.info('Installation cancelled. No changes made.')
    } catch (err) {
      toast.error(
        `Couldn't install the note types: ${err instanceof Error ? err.message : String(err)}`,
      )
    } finally {
      await ankiModels.loadModels()
      installingNoteTypes.value = false
    }
  }

  // ── Media: requests, cache and object URLs (see useMediaStore) ────────────────────────
  // Equivalent payload budget to the old 48 million base64 characters.
  const MEDIA_CACHE_BYTES = 36_000_000
  const mediaStore = useMediaStore({
    send: (payload, port) => ws.send(payload, port),
    isShown: (line) =>
      sessions.sessionFor(line.sourcePort).messages.some((m) => m.uid === line.uid),
    maxBytes: MEDIA_CACHE_BYTES,
  })
  const loadingMedia = mediaStore.loading

  const transcripts = useTranscripts((payload, port) => ws.send(payload, port))

  // ── Players ───────────────────────────────────────────────────────────────────────────
  const sessions = usePlayerSessions({
    cancelRequests: (port, reason) => mediaStore.cancel(reason, port),
    forgetMedia: (port) => mediaStore.forgetPort(port),
    lineRemoved: (line) => {
      clearThumbHover(line.uid)
      mediaStore.forgetLine(line.uid)
    },
    cleared: (port) => {
      if (activePort.value === port) resetPreview()
    },
  })
  const activePort = ref<number>()
  // Set when the user picks an instance from the menu, so a reconnect of the page's own
  // server doesn't take the controls away from it (see pickActivePort).
  let activePortPinned = false
  const active = computed(() => sessions.sessionFor(activePort.value ?? 0))
  const serverInfo = computed(() => active.value.info)
  const messages = computed(() => active.value.messages)
  const mediaPath = computed(() => active.value.path)
  const primaryTrack = computed(() => active.value.primary)
  const secondaryTrack = computed(() => active.value.secondary)
  const tracksKnown = computed(() => active.value.tracksKnown)
  const playbackPaused = computed(() => active.value.paused)

  const titleFromMediaPath = (path: string) => titleFromPath(path, settings.value.display)
  watch(mediaPath, (path) => {
    document.title = path ? titleFromMediaPath(path) : 'mpv-subtitleminer'
  })
  // Anki metadata value for the playing media. Empty when nothing is playing.
  function buildMetadataValue(): string {
    if (!mediaPath.value) return ''
    const title = titleFromMediaPath(mediaPath.value)
    return title ? `source:${title}` : ''
  }

  function cleanSentence(text: string): string {
    const { sentenceCleanRegex, sentenceCleanRegexEnabled } = settings.value.display
    return applyCleanRegex(text, sentenceCleanRegex, sentenceCleanRegexEnabled)
  }
  function cleanSecondary(text: string): string {
    const { secondaryCleanRegex, secondaryCleanRegexEnabled } = settings.value.display
    return applyCleanRegex(text, secondaryCleanRegex, secondaryCleanRegexEnabled)
  }

  // ── Timeline lines, filter and selection ──────────────────────────────────────────────
  const trackMessages = computed(() =>
    messages.value.filter((line) => onSelectedTrack(active.value, line)),
  )
  const filter = useSubtitleFilter(trackMessages)
  const visibleMessages = computed(() => trackMessages.value.filter(filter.isVisible))
  const primaryMessages = computed(() =>
    visibleMessages.value.filter((m) => m.track === 'primary').sort(sortByTime),
  )
  const secondaryMessages = computed(() =>
    visibleMessages.value.filter((m) => m.track === 'secondary').sort(sortByTime),
  )

  const selection = useSelection(
    computed(() => active.value.selection),
    primaryMessages,
    secondaryMessages,
    activePort,
  )
  const {
    primary: selectedMessages,
    secondary: selectedSecondary,
    isSelected,
    isSelectedSecondary,
    isAutoSecondary,
    hasSelection,
    togglePrimary,
    toggleSecondary,
    clear: clearSelection,
    autoSecondary: autoSecondaryMatches,
    gapCount: selectionGapCount,
    fillGaps: fillSelectionGaps,
  } = selection
  const selectionRangeAnchorUid = computed(() => selection.range.value?.last.uid ?? null)
  const selectionAudioLoading = computed(() => {
    const range = selection.range.value
    return range ? !!loadingMedia[mediaKey(range.first, 'audio', range.last)] : false
  })

  // Escape deselects everything, unless something else uses the key (settings, menus)
  // or the focus is in a text field.
  function onSelectionKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented || showSettings.value || showEpisode.value) return
    const el = e.target
    if (el instanceof HTMLElement && el.closest('input, textarea, select, [contenteditable]')) {
      return
    }
    if (hasSelection.value) clearSelection()
  }
  onMounted(() => window.addEventListener('keydown', onSelectionKeydown))
  onBeforeUnmount(() => window.removeEventListener('keydown', onSelectionKeydown))

  // ── Timeline scrolling and the screenshot preview ─────────────────────────────────────
  const mainRef = ref<HTMLElement | null>(null)
  const timelineRef = ref<{ offsetOf: (t: number) => number } | null>(null)

  // Scroll so the given subtitle sits just below the sticky header. The header's own height
  // cancels out (it occupies the top of the scroll content), so the target is simply its
  // offset on the time axis minus a small margin.
  const scrollToSubtitle = (msg: SubtitleMessage) => {
    const el = mainRef.value
    const timeline = timelineRef.value
    if (!el || !timeline) return
    // Glide rather than jump, unless the OS asks for reduced motion.
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollTo({
      top: Math.max(0, timeline.offsetOf(msg.sub_start) - 16),
      behavior: reduceMotion ? 'auto' : 'smooth',
    })
  }

  // Floating screenshot preview, anchored to the hovered block's screenshot button and
  // rendered via Teleport so the block's overflow doesn't clip it.
  const thumbHover = ref<{ uid: string; top: number; left: number } | null>(null)
  const setThumbHover = (msg: SubtitleMessage, e: MouseEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    thumbHover.value = {
      uid: msg.uid,
      top: Math.min(rect.bottom + 8, window.innerHeight - 256),
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 432)),
    }
  }
  function clearThumbHover(uid: string) {
    if (thumbHover.value?.uid === uid) thumbHover.value = null
  }
  const thumbPreview = computed(() => {
    const hover = thumbHover.value
    if (!hover) return null
    const msg = messages.value.find((m) => m.uid === hover.uid)
    if (!msg?.thumbnail?.url) return null
    return { src: msg.thumbnail.url, top: hover.top, left: hover.left }
  })
  // Click the screenshot button to request it; hovering shows the preview once loaded.
  const onThumbButtonClick = (msg: SubtitleMessage, e: MouseEvent) => {
    if (!loadingMedia[mediaKey(msg, 'thumbnail')])
      void loadMedia(msg, 'thumbnail').catch((err: Error) => toast.error(err.message))
    setThumbHover(msg, e)
  }
  const thumbnailKey = (msg: SubtitleMessage) => mediaKey(msg, 'thumbnail')

  function clearMessages() {
    const port = activePort.value
    if (port === undefined) return
    sessions.clear(port, false)
    ws.send({ request: 'clear' }, port)
  }

  const host = computed(() => settings.value.connection.host)
  // The server that served this page (null if none at the configured host).
  const pagePort = computed(() => servingPort(location, host.value))
  const ports = computed(() => connectionPorts(settings.value.connection.ports, pagePort.value))

  // ── Playback position and scrubbing ───────────────────────────────────────────────────
  // Don't run the line on for long if reports stop (e.g. mpv froze or the socket stalled).
  const MAX_EXTRAPOLATION_SEC = 1
  // While the ruler is being dragged, the playhead follows the pointer instead of mpv.
  let scrubTime: number | null = null
  // After a scrub, reports from before the seek landed are ignored so the line doesn't
  // flick back: until one arrives near the drop point, or SEEK_SETTLE_MS have passed.
  let seekPending: { time: number; until: number } | null = null
  const SEEK_SETTLE_MS = 1500
  // Seeks while dragging are keyframe seeks, sent at most every SCRUB_SEND_MS so mpv can
  // keep up; letting go sends one exact seek to where the pointer ended.
  const SCRUB_SEND_MS = 80
  let scrubLastSent = 0
  // When the server last said mpv couldn't take a seek or pause, so a drag doesn't toast
  // once per seek.
  let lastCommandErrorAt = -Infinity

  function playheadTime(): number | null {
    if (scrubTime !== null) return scrubTime
    const p = sessions.positionOf(activePort.value)
    if (!p) return null
    if (p.paused) return p.time
    const elapsed = Math.min((performance.now() - p.at) / 1000, MAX_EXTRAPOLATION_SEC)
    return p.time + elapsed * p.speed
  }
  const canSeek = () => !!sessions.positionOf(activePort.value)

  function sendSeek(time: number, exact: boolean) {
    sendToPort({ request: 'seek', time, exact }, activePort.value)
  }

  function onScrub(t: number, phase: 'start' | 'move' | 'end') {
    const now = performance.now()
    if (phase === 'start') {
      scrubTime = t
      scrubLastSent = now
      sendSeek(t, false)
    } else if (phase === 'move') {
      if (scrubTime === null) return
      scrubTime = t
      if (now - scrubLastSent >= SCRUB_SEND_MS) {
        scrubLastSent = now
        sendSeek(t, false)
      }
    } else if (scrubTime !== null) {
      scrubTime = null
      sendSeek(t, true)
      // Hold the line where it was dropped until mpv reports the new position.
      seekPending = { time: t, until: now + SEEK_SETTLE_MS }
      const last = sessions.positionOf(activePort.value)
      if (last) Object.assign(last, { time: t, at: now })
    }
  }

  // Play/pause button and keyboard shortcut
  function togglePause() {
    if (playbackPaused.value === null) return
    sendToPort({ request: 'toggle_pause' }, activePort.value)
  }

  function chooseTrack(slot: SubtitleTrack, id: number | null) {
    if (activePort.value === undefined) return
    sendToPort({ request: 'set_track', slot, id }, activePort.value)
  }

  // Space toggles play/pause, except while typing or with the settings page open.
  // preventDefault also stops the page scrolling and a focused button being "clicked".
  function onPlayPauseKeydown(e: KeyboardEvent) {
    if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
    if (showSettings.value || showEpisode.value || playbackPaused.value === null) return
    const el = e.target as HTMLElement | null
    if (el?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))
      return
    e.preventDefault()
    togglePause()
  }
  onMounted(() => window.addEventListener('keydown', onPlayPauseKeydown))
  onBeforeUnmount(() => window.removeEventListener('keydown', onPlayPauseKeydown))

  // ── Server messages ───────────────────────────────────────────────────────────────────
  function onServerMessage(data: JsonValue, port: number) {
    if (!isJsonObject(data)) return
    const type = data.type
    if (typeof type !== 'string') return
    const d = data
    const source = sessions.sessionFor(port)
    if (type === 'mine' && typeof d.token === 'string' && Array.isArray(d.ids)) {
      const token = d.token
      const session = source.session
      void mineFromMpv(port, d.ids, asNumber(d.started_ms) ?? 0).then((message) => {
        ws.send({ request: 'mining_result', token, message, session_id: session }, port)
      })
      return
    }
    if (type === 'media_changed') {
      sessions.changeMedia(port, asString(d.path))
      return
    }
    if (type === 'tracks') {
      sessions.setTracks(port, {
        primary: parseLoadedTrack(d.primary),
        secondary: parseLoadedTrack(d.secondary),
        available: parseAvailableTracks(d.available),
      })
      return
    }
    if (type === 'server_info') {
      const ffmpeg = d.ffmpeg !== undefined && isJsonObject(d.ffmpeg) ? d.ffmpeg : {}
      const session = asString(d.session_id) ?? ''
      sessions.identify(port, session)
      source.info = {
        version: asString(d.version) ?? '?',
        ffmpegFound: ffmpeg.found === true,
        ffmpegVersion: asString(ffmpeg.version),
        canUpdate: d.can_update === true,
        restartMpv: d.restart_mpv === true,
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
      const lines = rows
        .filter(isJsonObject)
        .map((row) => parseSubtitleMessage(row, port, source.session))
        .filter((line): line is SubtitleMessage => line !== null)
      const newest = sessions.appendHistory(port, lines)
      if (newest && port === activePort.value && scrubTime === null)
        void nextTick(() => scrollToSubtitle(newest))
      return
    }
    if (type === 'update_status') {
      if (port === (updating.value ? updatePort : activePort.value))
        onUpdateStatus(asString(d.state) ?? '', asString(d.version), asString(d.message))
      return
    }
    if (type === 'playback') {
      const time = asNumber(d.time)
      source.paused = time === null ? null : d.paused === true
      if (port === activePort.value && seekPending) {
        const settled = time !== null && Math.abs(time - seekPending.time) < 1
        if (!settled && performance.now() < seekPending.until) return
        seekPending = null
      }
      sessions.setPosition(
        port,
        time === null ? null : { time, paused: d.paused === true, speed: asNumber(d.speed) ?? 1 },
      )
      return
    }
    if (type === 'subtitle') {
      const msg = parseSubtitleMessage(d, port, source.session)
      if (!msg) return
      sessions.append(port, msg)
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
      const action =
        request === 'seek' ? 'seek' : request === 'set_track' ? 'track change' : 'play/pause'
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
      type === 'transcript' ||
      type === 'media_error'
    ) {
      if (!transcripts.receive(d, port)) mediaStore.receive(d, port)
    }
  }

  const ws = useWebSocket({
    host,
    ports,
    retryDelay: 1000,
    onBinary: (frame, port) => void mediaStore.receiveBinary(frame, port),
    onMessage: onServerMessage,
    onStatusChange: (status, _port, message) => {
      if (status === 'connected') {
        toast.success(message)
      } else if (status === 'connecting') {
        toast.info(message)
      }
    },
  })

  const sendToPort = (payload: JsonValue, port: number | undefined): boolean => {
    if (!port) return false
    return ws.send(payload, port)
  }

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
      if (port !== undefined && sessions.sessionFor(port).info)
        ws.send({ request: 'mining_page', active: true }, port)
    },
    { flush: 'sync' },
  )
  watch(
    ws.connectedPorts,
    (ports, previous) => {
      for (const port of previous)
        if (!ports.includes(port)) {
          sessions.disconnected(port)
          transcripts.cancel(port, 'mpv disconnected.')
        }
      if (activePort.value === undefined || !ports.includes(activePort.value))
        activePortPinned = false
      activePort.value = pickActivePort(ports, activePort.value, pagePort.value, activePortPinned)
    },
    { flush: 'sync' },
  )

  onBeforeUnmount(() => {
    resetPreview()
    mediaStore.clear('page closed')
    ws.disconnect()
  })

  // Opens a note in Anki's browser (card selected, fields in the editor), then asks the
  // server to bring Anki's windows to the front: AnkiConnect's own attempt is usually
  // ignored by the OS when Anki isn't the active app, and a web page can't raise another
  // app's windows. Without a connected server Anki may stay behind the browser.
  async function showNoteInAnki(noteId: number) {
    await anki.openNoteInBrowser(noteId)
    const port = activePort.value
    if (port !== undefined) ws.send({ request: 'focus_anki' }, port)
  }

  async function browseNotes(noteIds: number[]) {
    try {
      await anki.guiBrowse(`nid:${noteIds.join(',')}`)
      const port = activePort.value
      if (port !== undefined) ws.send({ request: 'focus_anki' }, port)
    } catch (err) {
      toast.error(
        `Couldn't open Anki's browser: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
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

  // ── Selection bar height ──────────────────────────────────────────────────────────────
  const selectionBarRef = ref<HTMLElement | null>(null)
  const selectionBarHeight = ref(0)
  let selectionBarObserver: ResizeObserver | null = null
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

  // ── Mining: undo history, markers and the shared lock ─────────────────────────────────
  const { recent, writeFields, undo, runCardFlow, sendingToAnki } = useMining<SubtitleMessage>(
    anki,
    toast,
    {
      busy: () =>
        syncing.value ||
        installingNoteTypes.value ||
        deletingExample.value !== null ||
        episode.phase.value === 'adding',
      changed: (note) => mined.changed(note),
      selection: () => [selection.selectedPrimary.value, selection.selectedSecondary.value],
      generation: selection.generation,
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

  const targetWarning = computed(() =>
    effectiveTargetNote.value
      ? alignmentWarning(effectiveTargetNote.value, settings.value.anki.word)
      : '',
  )
  const targetExamples = computed(() =>
    effectiveTargetNote.value
      ? noteExamples(effectiveTargetNote.value, settings.value.anki.word)
      : [],
  )

  // ── Fill vs. add-another-example ─────────────────────────────────────────────────────
  // A card the app has already mined defaults to "append", a fresh Yomitan card to "fill".
  // The user can override per card from the selection bar.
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
  const exampleMode = computed<ExampleMode>(
    () =>
      exampleModeOverride.value ??
      defaultExampleMode(effectiveTargetNote.value, settings.value.anki.word),
  )
  const nextExampleNumber = computed(() => targetExamples.value.length + 1)

  // Delete one example from the target card (from the Examples menu).
  const deletingExample = ref<number | null>(null)
  const writing = computed<boolean>(
    () =>
      syncing.value ||
      installingNoteTypes.value ||
      sendingToAnki.value ||
      deletingExample.value !== null ||
      episode.phase.value === 'adding',
  )
  async function deleteTargetExample(index: number) {
    const guard = wordSnapshot()
    const shown = effectiveTargetNote.value
    const expected = targetExamples.value[index]
    if (!shown || !expected || writing.value) return
    deletingExample.value = index
    try {
      // Re-read the card and make sure the example is still the one the menu showed, so
      // an edit made in Anki meanwhile can't make this delete a different example.
      const note = await anki.getNote(shown.noteId)
      if (!note) throw new DestinationConflict('The card no longer exists in Anki')
      guard.check()
      if (!sameExample(noteExamples(note, guard.config)[index], expected)) {
        throw new DestinationConflict(
          'The card was changed in Anki. Check its examples and try again.',
        )
      }
      const label = `Deleted example #${index + 1} on note #${note.noteId}`
      const change = await writeFields(
        note,
        deleteExample(fieldGetter(note), guard.config, index),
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
      targetCardPreview.value = targetNote
        ? cardLabel(targetNote, frontField) || `Note #${targetNote.noteId}`
        : null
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
  const isMined = (text: string) => mined.marked(text)
  let targetCardPoll: ReturnType<typeof setInterval> | undefined
  watch(
    () => hasSelection.value && ankiConfigured.value && pageVisible.value,
    (on) => {
      clearInterval(targetCardPoll)
      targetCardPoll = on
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

  // ── Media for previews and cards ──────────────────────────────────────────────────────
  const audioParamsFor = (media: MediaSettings): AudioParams => {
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
    const time = sessions.positionOf(msg.sourcePort)?.time
    return time !== undefined && time >= msg.sub_start && time < (end ?? msg).sub_end ? time : null
  }

  const imageParamsFor = (capture: boolean): ImageParams => {
    const media = settings.value.media
    return {
      image_config: {
        mpv: capture ? media.imageCapture : null,
        format: media.imageAdvanced ? media.imageAdvancedExtension : media.imageFormat,
        quality: media.imageQuality,
        is_animated: media.imageAnimated,
        size: media.imageSize,
        advanced_args: media.imageAdvanced ? media.imageAdvancedArgs : null,
      },
    }
  }

  const currentAudio = ref<HTMLAudioElement | null>(null)
  let previewSequence = 0
  async function requestAudio(
    first: SubtitleMessage,
    last?: SubtitleMessage,
    preview?: MediaSettings,
  ) {
    const sequence = ++previewSequence
    try {
      const data = await loadMedia(first, 'audio', last, 'normal', preview)
      if (sequence === previewSequence) playAudio(data)
    } catch (err) {
      if (sequence === previewSequence)
        toast.error(err instanceof Error ? err.message : 'Audio preview failed')
    }
  }

  // Preview from Settings → Media, with the settings being edited.
  function previewAudio(media: MediaSettings) {
    const span = selection.span.value
    if (span)
      void requestAudio(
        span.first,
        selection.selectedPrimary.value.length > 1 ? span.last : undefined,
        media,
      )
  }
  const requestSelectionAudioRange = () => {
    const range = selection.range.value
    if (!range) return
    if (selection.selectedPrimary.value.some((m) => m.sourcePort !== range.first.sourcePort)) {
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
      audioField ? loadMedia(first, 'audio', end, 'high') : undefined,
      imageField ? loadMedia(first, 'thumbnail', end, 'high') : undefined,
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

  // ── The write path ────────────────────────────────────────────────────────────────────
  // Page actions, mpv shortcuts and offline replay all commit through commitDraft.
  const noteStore: NoteStore = {
    ping: async () => {
      await anki.getVersion()
    },
    getNote: (noteId) => anki.getNote(noteId),
    getLastNote: (noteType, deck) => anki.getLastNote(noteType, deck),
    storeMedia: (filename, data) => anki.storeMediaFile(filename, data),
    addNote: (deck, noteType, fields, tags) => anki.addNote(deck, noteType, fields, tags),
    writeFields: (note, fields, label) => writeFields(note, fields, label),
    addTags: async (noteIds, tags) => {
      await anki.addTags(noteIds, tags)
    },
  }

  function commitContext(options: {
    check: () => void
    /** Whether the user can be asked; otherwise a needed confirmation pauses for review. */
    canConfirm: boolean
    beforeWrite?: () => Promise<void>
    queued?: boolean
  }): CommitContext {
    return {
      store: noteStore,
      current: () => settings.value.anki,
      duplicate: (text, queued, replacing) => mined.duplicate(text, queued, replacing),
      added: (note) => mined.changed(note),
      confirm: options.canConfirm ? (message) => window.confirm(message) : undefined,
      check: options.check,
      beforeWrite: options.beforeWrite ?? (() => {}),
      queued: options.queued ?? false,
      fallbackTarget: () => effectiveTargetNote.value,
      warn: (message) => toast.warning(message),
    }
  }

  // Commits a draft prepared on the page. Unreachable Anki queues it: as a certain retry
  // before the write was sent, and for review when the write's outcome is unknown.
  async function commitOrQueue(draft: Draft, ctx: CommitContext) {
    try {
      return await commitDraft(draft, ctx)
    } catch (error) {
      if (error instanceof anki.AnkiUnavailable) return { queued: await offline.save(draft, false) }
      if (error instanceof UnknownOutcome) return { queued: await offline.save(draft, true) }
      throw error
    }
  }

  const offline = useOfflineQueue(
    toast,
    () => writing.value,
    async (draft, manual, beforeWrite) => {
      const guard = draft.kind === 'word' ? wordSnapshot() : sentenceSnapshot()
      const { message, result } = await commitDraft(
        draft,
        commitContext({ check: guard.check, canConfirm: manual, beforeWrite, queued: true }),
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
    return sendSelectionToAnki(
      [lines, matchingTranslations(lines, secondaryMessages.value)],
      started,
    )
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
        const guard = wordSnapshot()
        const config = guard.config
        const { audioField, imageField, noteType, deck, frontField } = config
        const picked = pickedTarget.value
        const generation = selection.generation()
        const lookup = shortcut && !hasSelection.value
        let shown = effectiveTargetNote.value
        if (lookup) {
          try {
            shown = picked
              ? await anki.getNote(picked.noteId)
              : await anki.getLastNote(noteType, deck)
            if (!shown) throw new DestinationConflict('No matching card in Anki.')
          } catch (err) {
            if (!(err instanceof anki.AnkiUnavailable)) throw err
            shown = null
          }
        }
        guard.check()
        if (lookup && (generation !== selection.generation() || picked !== pickedTarget.value))
          throw new MiningCancelled('Target changed. Check the mining page.')
        if (!shown && !lookup && !offlineTarget.value)
          throw Error('Wait for the target card to load.')
        if (shown && picked && picked.noteId !== shown.noteId)
          throw Error('Wait for the target card to load.')
        const misaligned = shown ? alignmentWarning(shown, config) : ''
        if (misaligned) throw new DestinationConflict(misaligned)
        const mode = lookup ? defaultExampleMode(shown, config) : exampleMode.value
        const index = lookup ? null : overwriteIndex.value
        const label =
          picked?.label ??
          (lookup
            ? shown?.fields[frontField]?.value.replace(/<[^>]*>/g, '').slice(0, 50)
            : targetCardPreview.value) ??
          ''
        // The age limit guards the automatic "newest card" choice against adding to a
        // stale card by accident; a card picked by hand is used whatever its age.
        const maxAgeMinutes = config.maxCardAgeMinutes ?? 5
        if (
          shown &&
          !picked &&
          maxAgeMinutes > 0 &&
          Date.now() - shown.noteId > maxAgeMinutes * 60000
        )
          throw new Error(
            `The newest card is too old (> ${maxAgeMinutes} minutes). Pick the card from the target list instead.`,
          )
        const shownId = shown?.noteId ?? null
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
          guard.check()
          if (shortcut) {
            if (
              Date.now() - pressedAt > 270000 ||
              !first ||
              activePort.value !== first.sourcePort ||
              !ws.connectedPorts.value.includes(first.sourcePort) ||
              !primaryMessages.value.some((m) => m.uid === first?.uid)
            )
              throw new MiningCancelled('Shortcut expired or video changed. Check the mining page.')
          } else if (
            picked !== pickedTarget.value ||
            (effectiveTargetNote.value?.noteId ?? null) !== shownId ||
            mode !== exampleMode.value ||
            index !== overwriteIndex.value
          ) {
            // The selection bar now shows a different destination than the one confirmed.
            throw new MiningCancelled('The target card or mode changed. Check it and send again.')
          }
        }
        check()
        if (!shown) return offline.save(draft, false)
        const saved = await commitOrQueue(draft, commitContext({ check, canConfirm: !shortcut }))
        if ('queued' in saved) return saved.queued
        successMessage = saved.message
        if (
          generation === selection.generation() &&
          picked === pickedTarget.value &&
          mode === exampleMode.value &&
          index === overwriteIndex.value
        ) {
          if (picked) pickedTarget.value = null
          exampleModeOverride.value = null
          overwriteIndex.value = null
        }
        void updateTargetCardPreview(true)
        return saved.result
      },
      shortcut,
    )
  }

  // Create a brand-new sentence card via addNote (no existing Yomitan card).
  const createSentenceCard = async () => {
    if (!sentenceConfigured.value) return
    // Without a primary line there is no text to build the note around, and
    // Anki rejects a note whose first field is empty.
    if (selection.selectedPrimary.value.length === 0) {
      toast.error('Select at least one primary-column subtitle to create a sentence card.')
      return
    }
    await runCardFlow(
      'Failed to create sentence card',
      (count) => `Created sentence card from ${count} subtitle(s)`,
      async ({ primaryMsgs, secondaryMsgs, first, last, mediaId }) => {
        const guard = sentenceSnapshot()
        const { primaryField, secondaryField, audioField, imageField, metadataField } = guard.config
        const fields: Record<string, string> = {}
        if (primaryField && primaryMsgs.length > 0)
          fields[primaryField] = escapeHtml(joinCleaned(primaryMsgs, cleanSentence))
        if (secondaryField && secondaryMsgs.length > 0)
          fields[secondaryField] = escapeHtml(joinCleaned(secondaryMsgs, cleanSecondary))
        if (metadataField) {
          const metadata = buildMetadataValue()
          if (metadata) fields[metadataField] = escapeHtml(metadata)
        }
        const draft: Draft = {
          kind: 'sentence',
          config: guard.config,
          text: joinCleaned(primaryMsgs, cleanSentence),
          fields,
          files: await prepareMedia(primaryMsgs, first, last, mediaId, audioField, imageField),
        }
        guard.check()
        const saved = await commitOrQueue(
          draft,
          commitContext({ check: guard.check, canConfirm: true }),
        )
        return 'queued' in saved ? saved.queued : saved.result
      },
    )
  }

  // Settings sent with media requests: one object per settings change, so keys are cheap.
  const mediaParams = computed(() => ({
    audio: audioParamsFor(settings.value.media),
    image: imageParamsFor(false),
    capture: imageParamsFor(true),
  }))

  function mediaSpec(
    msg: SubtitleMessage,
    type: MediaKind,
    end?: SubtitleMessage,
    preview?: MediaSettings,
  ): MediaSpec {
    const frame = type === 'thumbnail' ? currentFrame(msg, end) : null
    const params = mediaParams.value
    return {
      type,
      line: msg,
      end,
      frame,
      preview: !!preview,
      params:
        type === 'audio'
          ? preview
            ? audioParamsFor(preview)
            : params.audio
          : frame === null
            ? params.image
            : params.capture,
    }
  }

  // The key for some media: one line, or a range from `msg` to `end`.
  const mediaKey = (msg: SubtitleMessage, type: MediaKind, end?: SubtitleMessage) =>
    mediaStore.key(mediaSpec(msg, type, end))

  // `priority`: `low` for a prefetch (the server runs those one at a time behind
  // everything else, and they can be abandoned; see prefetchSelection), `high` for a card
  // being sent.
  async function loadMedia(
    msg: SubtitleMessage,
    type: MediaKind,
    end?: SubtitleMessage,
    priority: MediaPriority = 'normal',
    preview?: MediaSettings,
  ): Promise<EncodedMedia> {
    const owner = sessions.sessionFor(msg.sourcePort)
    if (
      msg.session !== owner.session ||
      (end && (end.session !== msg.session || end.sourcePort !== msg.sourcePort))
    )
      throw new Error('Subtitle source changed.')
    return mediaStore.load(mediaSpec(msg, type, end, preview), priority)
  }

  // ── Mining a whole episode ────────────────────────────────────────────────────────────
  const showEpisode = ref(false)
  const episode = useEpisodeMining({
    anki: {
      existingValues: anki.existingValues,
      createDeck: anki.createDeck,
      storeMedia: anki.storeMediaFile,
      addNote: anki.addNote,
    },
    yomitan,
    highlights: async (lines, explainIn, signal, onProgress) =>
      findHighlights(lines, aiService(settings.value.episode), explainIn, signal, onProgress),
    checkWords: async (words, explainIn, signal, onProgress) =>
      checkWords(words, aiService(settings.value.episode), explainIn, signal, onProgress),
    transcript: (signal) => {
      const port = activePort.value
      if (port === undefined) throw new Error('Not connected to mpv.')
      return transcripts.request(port, active.value.session, signal)
    },
    source: () => ({
      title: mediaPath.value ? titleFromMediaPath(mediaPath.value) : '',
      metadata: buildMetadataValue(),
      translationLanguage: secondaryTrack.value?.lang ?? '',
    }),
    settings: () => settings.value,
    fieldsFor: ankiModels.fieldsFor,
    isVisible: filter.isVisible,
    cleanSentence,
    cleanSecondary,
    loadMedia: (line, type, end) => loadMedia(line, type, end),
    busy: () => writing.value,
  })
  const episodeWorking = computed(
    () => episode.phase.value === 'searching' || episode.phase.value === 'adding',
  )
  // The video the episode page is about. A run that's under way when the next video starts
  // finishes first, so this is checked again when the page is opened.
  let episodePath: string | null = null
  function followVideo() {
    if (!mediaPath.value || mediaPath.value === episodePath || episodeWorking.value) return
    episodePath = mediaPath.value
    episode.reset()
  }
  watch(mediaPath, followVideo)
  function openEpisode() {
    // Decks can be made in Anki while the page is open.
    void ankiModels.loadModels()
    followVideo()
    showEpisode.value = true
  }
  // One click, for when reviewing the list is turned off. The page shows the progress.
  function mineEpisodeNow() {
    showEpisode.value = true
    if (episodeWorking.value) return
    followVideo()
    episode.resetDeck()
    void episode.searchAndAdd()
  }
  watch(episode.result, (result) => {
    if (!result || showEpisode.value) return
    const text = `Added ${result.noteIds.length} cards to ${result.deck}. ${result.stopped}`
    const options = { action: { label: 'Show', onClick: () => (showEpisode.value = true) } }
    if (result.stopped || result.failures.length) toast.warning(text, options)
    else toast.success(text, options)
  })
  onBeforeUnmount(() => episode.cancel())

  // ── Prefetch: encode the selection's media while paused ──────────────────────────────────
  // Lines are usually selected with playback paused, just before sending them to Anki. Once
  // the selection has been still for PREFETCH_DELAY_MS, the screenshot and audio that a
  // send would use are requested quietly, so they're usually ready when Send is pressed.
  // Changing the selection abandons them (the server stops encoding).
  const PREFETCH_DELAY_MS = 600
  let prefetchTimer: ReturnType<typeof setTimeout> | undefined
  let prefetchKeys: string[] = []

  function prefetchSelection() {
    const span = selection.span.value
    const primary = selection.selectedPrimary.value
    if (!span || playbackPaused.value !== true) return
    if (primary.some((m) => m.sourcePort !== span.first.sourcePort)) return
    // The same first/end line that prepareMedia uses.
    const end = primary.length > 1 ? span.last : undefined
    const { word, sentence } = settings.value.anki
    const wanted: Record<MediaKind, boolean> = {
      audio: !!(word.audioField || sentence.audioField),
      thumbnail: !!(word.imageField || sentence.imageField),
    }
    for (const type of ['audio', 'thumbnail'] as const) {
      if (!wanted[type]) continue
      prefetchKeys.push(mediaKey(span.first, type, end))
      void loadMedia(span.first, type, end, 'low').catch(() => {})
    }
  }

  function schedulePrefetch() {
    clearTimeout(prefetchTimer)
    if (playbackPaused.value === true && selectedMessages.value.size > 0)
      prefetchTimer = setTimeout(prefetchSelection, PREFETCH_DELAY_MS)
  }

  // A different selection no longer needs the old one's media.
  watch([selectedMessages, activePort], () => {
    for (const key of prefetchKeys) mediaStore.release(key)
    prefetchKeys = []
    schedulePrefetch()
  })
  // Pausing with lines already selected prefetches too; resuming lets running ones finish.
  watch(playbackPaused, schedulePrefetch)
  onBeforeUnmount(() => clearTimeout(prefetchTimer))

  // Example data for the word-card preview in Settings. Only evaluated while it's open.
  const PREVIEW_IMAGE_PLACEHOLDER =
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">' +
        '<rect width="320" height="180" fill="#3a4250"/>' +
        '<text x="160" y="96" font-family="sans-serif" font-size="20" fill="#cfd7e3"' +
        ' text-anchor="middle">Screenshot</text></svg>',
    )
  const previewExample = computed<PreviewExample>(() => {
    const primary = primaryMessages.value.at(-1)
    const secondary = secondaryMessages.value.at(-1)
    const withThumb = messages.value.filter((m) => m.thumbnail).at(-1)
    return {
      sentence:
        (primary && cleanSentence(primary.subtitle)) ||
        'Example sentence from the primary subtitle track.',
      secondary:
        (secondary && cleanSecondary(secondary.subtitle)) ||
        'Example sentence from the secondary subtitle track.',
      imageSrc: withThumb?.thumbnail?.url ?? PREVIEW_IMAGE_PLACEHOLDER,
    }
  })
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
          v-else-if="updatePhase === 'restart-mpv' || serverInfo?.restartMpv"
          class="update-pill"
          type="button"
          title="The update is installed, but mpv is still running the old script. Close mpv and open it again."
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
              {{
                sessions.sessionFor(port).path
                  ? titleFromMediaPath(sessions.sessionFor(port).path!)
                  : 'mpv'
              }}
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
        <button
          v-if="!settings.episode.review && !episodeWorking"
          class="btn"
          type="button"
          :disabled="ws.status.value !== 'connected' || writing"
          title="Find everything new in this video's subtitles and add it to Anki without a review"
          @click="mineEpisodeNow"
        >
          Add all new words
        </button>
        <button
          class="btn"
          type="button"
          title="Find the new words and expressions in this video's subtitles"
          @click="openEpisode"
        >
          {{ episodeWorking ? 'Mining episode…' : 'Mine episode' }}
        </button>
        <button class="btn ghost" type="button" @click="openSettings()">⚙ Settings</button>
      </div>
      <NowPlaying
        v-if="ws.status.value === 'connected'"
        class="topbar-now-playing"
        :media-path="mediaPath"
        :primary="primaryTrack"
        :secondary="secondaryTrack"
        :tracks-known="tracksKnown"
        :available="active.available"
        :restart-mpv="serverInfo?.restartMpv ?? false"
        @choose="chooseTrack"
      />
    </header>

    <main ref="mainRef" class="main">
      <div v-if="messages.length === 0" class="empty">
        {{
          primaryTrack?.image
            ? 'This subtitle track is made of pictures, so it has no text. Choose another one above.'
            : 'Waiting for subtitles...'
        }}
      </div>
      <SubtitleTimeline
        v-else
        ref="timelineRef"
        :primary="primaryMessages"
        :secondary="secondaryMessages"
        :display="settings.display"
        :filter-columns="filter.columns.value"
        :is-selected="isSelected"
        :is-selected-secondary="isSelectedSecondary"
        :is-auto-secondary="isAutoSecondary"
        :is-mined="isMined"
        :clean-sentence="cleanSentence"
        :clean-secondary="cleanSecondary"
        :loading-media="loadingMedia"
        :thumbnail-key="thumbnailKey"
        :range-anchor-uid="selectionRangeAnchorUid"
        :range-audio-loading="selectionAudioLoading"
        :playhead-time="playheadTime"
        :connected="ws.status.value === 'connected'"
        :can-seek="canSeek"
        @toggle-primary="togglePrimary"
        @toggle-secondary="toggleSecondary"
        @play-audio="(msg) => requestAudio(msg)"
        @play-range="requestSelectionAudioRange"
        @thumb-click="onThumbButtonClick"
        @thumb-enter="setThumbHover"
        @thumb-leave="clearThumbHover"
        @toggle-filter="filter.toggle"
        @show-all="filter.showAll"
        @update:show-secondary="(v) => (settings.display.showSecondaryColumn = v)"
        @update:column-fraction="(v) => (settings.display.primaryColumnFraction = v)"
        @scrub="onScrub"
      />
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

    <SettingsPage
      v-if="showSettings"
      v-model:tab="settingsTab"
      :settings="settings"
      :models="ankiModels"
      :mpv-status="ws.status.value"
      :mpv-ports="ws.connectedPorts.value"
      :server-info="serverInfo"
      :page-version="PAGE_VERSION"
      :latest-release="latestRelease"
      :update-error="updateError"
      :checking-updates="checkingUpdates"
      :installed-version="installedVersion"
      :update-phase="updatePhase"
      :update-message="updateMessage"
      :installing-note-types="installingNoteTypes"
      :writing="writing"
      :can-preview="selectedMessages.size > 0"
      :preview-example="previewExample"
      @save="saveSettings"
      @cancel="showSettings = false"
      @install-note-types="installNoteTypes"
      @preview-audio="previewAudio"
      @check-updates="checkForUpdates(true)"
      @update="updateNow"
    />

    <EpisodePage
      v-if="showEpisode"
      :mining="episode"
      :options="settings.episode"
      :title="mediaPath ? titleFromMediaPath(mediaPath) : ''"
      :decks="ankiModels.decks.value"
      :sentence-fields="ankiModels.fieldsFor(settings.anki.sentence.noteType)"
      :connected="ws.status.value === 'connected'"
      @change="(value) => Object.assign(settings.episode, value)"
      @close="showEpisode = false"
      @browse="(ids) => void browseNotes(ids)"
    />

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

<style scoped src="./styles/buttons.css"></style>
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
</style>
