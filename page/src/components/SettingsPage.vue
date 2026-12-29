<script setup lang="ts">
  // The full-window settings page. It owns the unsaved form state: opening it copies the
  // saved settings, Save emits the edited copy and Cancel (or Escape) discards it.
  import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
  import FieldSelect from './FieldSelect.vue'
  import MediaConfiguration from './MediaConfiguration.vue'
  import NotePreview from './NotePreview.vue'
  import NoteTypeSuggestion from './NoteTypeSuggestion.vue'
  import SetupChecklist from './SetupChecklist.vue'
  import YomitanFieldGuide from './YomitanFieldGuide.vue'
  import * as anki from '../services/ankiConnect'
  import { NOTE_TYPE_DOCS, STYLE_VERSION, SUBMINER_NOTE_TYPES } from '../services/noteTypes'
  import type { LatestRelease, UpdatePhase } from '../services/updates'
  import { DEFAULT_PORTS, cloneSettings, defaultSettings } from '../services/settings'
  import type { AnkiModels } from '../composables/useAnkiModels'
  import type { ConnectionStatus } from '../composables/useWebSocket'
  import type { ServerInfo } from '../types/server'
  import type {
    AnkiSettings,
    CardStyle,
    ConnectionSettings,
    DisplaySettings,
    MediaSettings,
    PreviewExample,
    Settings,
    SettingsTab,
  } from '../types/settings'
  import {
    type CardSection,
    guessSentenceFields,
    guessWordFields,
    parsePorts,
    parseTags,
    sentenceFieldRows,
    wordFieldRows,
  } from '../utils/fieldMapping'
  import { preserveHtmlTags } from '../utils/htmlUtils'
  import { PPS_MAX, PPS_MIN } from '../utils/timelineLayout'
  import { suggestYomitanMarker } from '../utils/yomitanMarkers'

  const props = defineProps<{
    settings: Settings
    models: AnkiModels
    tab: SettingsTab
    mpvStatus: ConnectionStatus
    mpvPorts: number[]
    serverInfo: ServerInfo | null
    pageVersion: string
    latestRelease: LatestRelease | null
    updateError: string | null
    checkingUpdates: boolean
    installedVersion: string
    updatePhase: UpdatePhase
    updateMessage: string | null
    installingNoteTypes: boolean
    writing: boolean
    canPreview: boolean
    previewExample: PreviewExample
  }>()

  const emit = defineEmits<{
    (e: 'save', value: Settings): void
    (e: 'cancel' | 'check-updates' | 'update'): void
    (e: 'install-note-types', style: CardStyle): void
    (e: 'preview-audio', media: MediaSettings): void
    (e: 'update:tab', tab: SettingsTab): void
  }>()

  const {
    status: connectionStatus,
    version: ankiVersion,
    error: connectionError,
    decks: deckNamesList,
    loading: loadingModels,
    loadError: modelsError,
    installedStyles: installedStyleVersions,
    modelNames,
    fieldsFor,
    test: testConnection,
  } = props.models

  const settingsTabs: { id: SettingsTab; label: string }[] = [
    { id: 'connection', label: 'Connection' },
    { id: 'word', label: 'Word mining' },
    { id: 'sentence', label: 'Sentence mining' },
    { id: 'display', label: 'Display & text' },
    { id: 'media', label: 'Media' },
  ]
  const settingsTab = computed({
    get: () => props.tab,
    set: (tab: SettingsTab) => emit('update:tab', tab),
  })
  const settingsScrollEl = ref<HTMLElement | null>(null)
  function selectSettingsTab(tab: SettingsTab) {
    settingsTab.value = tab
    settingsScrollEl.value?.scrollTo({ top: 0 })
  }

  // ── Unsaved form state, copied from the saved settings when the page opens ─────────────
  const initial = cloneSettings(props.settings)
  const localSettings = ref<AnkiSettings>(initial.anki)
  const localConnection = ref<ConnectionSettings>(initial.connection)
  const localMedia = ref<MediaSettings>(initial.media)
  const localStyle = ref<CardStyle>(initial.cardStyle)
  const localDisplay = ref<DisplaySettings>(initial.display)
  // Raw text inputs, kept as typed so re-rendering the parsed value never moves the cursor.
  const localPortInput = ref(initial.connection.ports.join(', '))
  const cardTagsInput = ref<Record<CardSection, string>>({
    word: initial.anki.word.tags.join(' '),
    sentence: initial.anki.sentence.tags.join(' '),
  })

  const settingsValid = computed(() => {
    const { noteType, sentenceField, secondaryField, audioField, imageField } =
      localSettings.value.word
    // Allow saving if word mining is not configured.
    if (!noteType) return true
    return !!sentenceField || !!secondaryField || !!audioField || !!imageField
  })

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

  function updateCardTags(section: CardSection, raw: string) {
    cardTagsInput.value[section] = raw
    onCardChange(section, 'tags', parseTags(raw))
  }

  // Picking a note type guesses its fields.
  function onCardModelChange(section: CardSection, value: string) {
    const fields = fieldsFor(value)
    localSettings.value = {
      ...localSettings.value,
      [section]: {
        ...localSettings.value[section],
        noteType: value,
        ...(section === 'word' ? guessWordFields(fields) : guessSentenceFields(fields)),
      },
    }
  }

  // Re-run the guesses for the current note type (button next to the field pickers).
  function autoMapFields(section: CardSection) {
    onCardModelChange(section, localSettings.value[section].noteType)
  }

  // A one-time guess of the extra-examples field can land while the page is open.
  watch(
    () => props.settings.anki.word.extraExamplesField,
    (field) => {
      if (localSettings.value.word.noteType === props.settings.anki.word.noteType)
        onCardChange('word', 'extraExamplesField', field)
    },
  )

  function updateLocalPorts(raw: string) {
    localPortInput.value = raw
    const parsed = parsePorts(raw)
    if (parsed.length) localConnection.value.ports = parsed
  }

  function resetLocalConnectionDefaults() {
    localConnection.value.host = defaultSettings.connection.host
    localConnection.value.ports = [...DEFAULT_PORTS]
    localPortInput.value = localConnection.value.ports.join(', ')
  }

  function saveSettings() {
    const media = { ...localMedia.value }
    if (media.imageAdvanced) {
      if (!media.imageAdvancedExtension) media.imageAnimated = false
    } else if (media.imageFormat !== 'avif' && media.imageFormat !== 'webp') {
      media.imageAnimated = false
    }
    emit(
      'save',
      cloneSettings({
        anki: localSettings.value,
        connection: localConnection.value,
        media,
        cardStyle: localStyle.value,
        display: localDisplay.value,
        // Edited on the episode page, not here.
        episode: initial.episode,
      }),
    )
  }

  const cancelSettings = () => emit('cancel')
  const installNoteTypes = () => emit('install-note-types', { ...localStyle.value })
  const previewAudio = () => emit('preview-audio', { ...localMedia.value })

  // The page covers the whole window, so Escape closes it (like Cancel).
  function onSettingsKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.defaultPrevented) cancelSettings()
  }
  onMounted(() => {
    window.addEventListener('keydown', onSettingsKeydown)
    if (connectionStatus.value === 'untested') void testConnection()
  })
  onBeforeUnmount(() => window.removeEventListener('keydown', onSettingsKeydown))

  // ── Word-card preview ─────────────────────────────────────────────────────────────────
  // Renders the newest note of the chosen type (the note the miner would update) with
  // example values laid over the mapped fields.
  const wordPreviewBaseNote = ref<anki.NoteInfo | null>(null)
  const wordPreviewBaseLoading = ref(false)

  async function loadWordPreviewBaseNote() {
    const noteType = localSettings.value.word.noteType
    wordPreviewBaseNote.value = null
    if (!noteType || connectionStatus.value !== 'connected') return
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
  watch([() => localSettings.value.word.noteType, connectionStatus], loadWordPreviewBaseNote, {
    immediate: true,
  })

  // Mirrors the field updates a word-card send makes, against the base note.
  const wordPreviewFields = computed(() => {
    const word = localSettings.value.word
    const base = wordPreviewBaseNote.value
    const example = {
      ...props.previewExample,
      audio: '[sound:mpv_subtitleminer_example.mp3]',
      image: `<img src="${props.previewExample.imageSrc}">`,
    }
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
</script>

<template>
  <Teleport to="body">
    <div class="settings-page" role="dialog" aria-label="Settings">
      <header class="settings-page-header">
        <h2>Settings</h2>
        <span v-if="!settingsValid" class="subtle"
          >Word mining needs at least one field to update.</span
        >
        <div class="settings-page-actions">
          <button class="btn ghost" title="Discard changes (Esc)" @click="cancelSettings">
            Cancel
          </button>
          <button class="btn primary" :disabled="!settingsValid" @click="saveSettings">Save</button>
        </div>
      </header>

      <div class="settings-page-main">
        <nav class="settings-nav" aria-label="Settings sections">
          <button
            v-for="item in settingsTabs"
            :key="item.id"
            type="button"
            class="settings-nav-item"
            :class="{ active: settingsTab === item.id }"
            :aria-current="settingsTab === item.id ? 'page' : undefined"
            @click="selectSettingsTab(item.id)"
          >
            {{ item.label }}
            <span
              v-if="item.id === 'connection' && connectionStatus === 'error'"
              class="nav-dot error"
              title="Can't reach AnkiConnect"
            ></span>
            <span
              v-else-if="item.id === 'connection' && connectionStatus === 'connected'"
              class="nav-dot ok"
              title="Connected to Anki"
            ></span>
            <span
              v-else-if="item.id === 'word' && !settingsValid"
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
                :mpv-status="mpvStatus"
                :mpv-ports="mpvPorts"
                :configured-ports="settings.connection.ports"
                :anki-status="connectionStatus"
                :anki-error="connectionError"
                :server-info="serverInfo"
                :page-version="pageVersion"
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
                @check-updates="emit('check-updates')"
                @update="emit('update')"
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
                          (e) => onCardChange('word', 'deck', (e.target as HTMLSelectElement).value)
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
                      <button class="btn ghost inline" type="button" @click="autoMapFields('word')">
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
                        :value="cardTagsInput.word"
                        placeholder="mpv-subtitleminer"
                        @input="(e) => updateCardTags('word', (e.target as HTMLInputElement).value)"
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
                        (e) => onCardModelChange('sentence', (e.target as HTMLSelectElement).value)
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
                      :value="cardTagsInput.sentence"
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
                        (localDisplay.timelineZoom = parseInt((e.target as HTMLInputElement).value))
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
                    >Applied globally to the filename (extension removed) to derive the page title.
                    Matches are stripped.</small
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
                :can-preview="canPreview"
                :default-settings="defaultSettings"
                @preview="previewAudio"
              />
            </section>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped src="../styles/buttons.css"></style>
<style scoped>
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
