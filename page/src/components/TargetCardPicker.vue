<script setup lang="ts">
  import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
  import * as anki from '../services/ankiConnect'
  import type { PickedCard } from '../types/anki'
  import { formatAge } from '../utils/time'

  const props = defineProps<{
    noteType: string
    deck: string
    frontField: string
    sentenceField: string
    /** The card picked by hand, or null to use the newest card automatically. */
    modelValue: PickedCard | null
    /** Short description of the automatic (newest) target, e.g. "拾う, made 2 min ago". */
    autoLabel: string
    /** The automatic target can't be used (none found / too old): style it as a warning. */
    autoWarning: boolean
    /** Note id of the automatic (newest) target, if there is one. */
    autoNoteId: number | null
    /** Opens a note in Anki's browser and brings Anki to the front. */
    openInAnki: (noteId: number) => Promise<void>
  }>()

  const emit = defineEmits<{
    (e: 'update:modelValue', value: PickedCard | null): void
  }>()

  const open = ref(false)
  const query = ref('')
  const results = ref<anki.NoteInfo[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  // 0 = "Newest card" row, 1..n = results.
  const highlighted = ref(0)
  const rootRef = ref<HTMLElement | null>(null)
  const inputRef = ref<HTMLInputElement | null>(null)
  const listRef = ref<HTMLElement | null>(null)

  const stripHtml = (s: string) =>
    s
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/\[sound:[^\]]*\]/g, '')
      .trim()

  function frontOf(note: anki.NoteInfo): string {
    const preferred = props.frontField ? note.fields[props.frontField]?.value : undefined
    const value =
      preferred || Object.values(note.fields).find((f) => stripHtml(f.value))?.value || ''
    return stripHtml(value) || `Note #${note.noteId}`
  }

  function sentenceOf(note: anki.NoteInfo): string {
    const value = props.sentenceField ? (note.fields[props.sentenceField]?.value ?? '') : ''
    const text = stripHtml(value)
    return text.length > 70 ? `${text.slice(0, 70)}…` : text
  }

  const ageOf = (note: anki.NoteInfo) => formatAge((Date.now() - note.noteId) / 60000)

  // Ignore responses from searches superseded by newer keystrokes.
  let searchSeq = 0
  async function runSearch() {
    const seq = ++searchSeq
    loading.value = true
    error.value = null
    try {
      const notes = await anki.searchNotes(props.noteType, props.deck, query.value)
      if (seq !== searchSeq) return
      results.value = notes
      highlighted.value = Math.min(highlighted.value, notes.length)
    } catch (err) {
      if (seq !== searchSeq) return
      results.value = []
      error.value = err instanceof Error ? err.message : 'Search failed'
    } finally {
      if (seq === searchSeq) loading.value = false
    }
  }

  let debounce: ReturnType<typeof setTimeout> | undefined
  watch(query, () => {
    highlighted.value = query.value ? 1 : 0
    clearTimeout(debounce)
    debounce = setTimeout(() => void runSearch(), 250)
  })

  function onDocumentPointerDown(e: PointerEvent) {
    if (rootRef.value && !rootRef.value.contains(e.target as Node)) close()
  }

  async function openPicker() {
    open.value = true
    query.value = ''
    highlighted.value = 0
    document.addEventListener('pointerdown', onDocumentPointerDown)
    void runSearch()
    await nextTick()
    inputRef.value?.focus()
  }

  function close() {
    open.value = false
    clearTimeout(debounce)
    document.removeEventListener('pointerdown', onDocumentPointerDown)
  }

  onBeforeUnmount(close)

  function choose(index: number) {
    if (index === 0) {
      emit('update:modelValue', null)
    } else {
      const note = results.value[index - 1]
      if (!note) return
      emit('update:modelValue', { noteId: note.noteId, label: frontOf(note) })
    }
    close()
  }

  async function onKeydown(e: KeyboardEvent) {
    const count = results.value.length + 1
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      highlighted.value = (highlighted.value + 1) % count
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      highlighted.value = (highlighted.value - 1 + count) % count
    } else if (e.key === 'Enter') {
      e.preventDefault()
      choose(highlighted.value)
      return
    } else if (e.key === 'Escape') {
      e.preventDefault()
      close()
      return
    } else {
      return
    }
    await nextTick()
    listRef.value
      ?.querySelector<HTMLElement>(`[data-index="${highlighted.value}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }

  // Opens the card in Anki's browser (with its fields in the editor) without choosing it.
  const opening = ref<number | null>(null)
  async function showInAnki(noteId: number) {
    opening.value = noteId
    error.value = null
    try {
      await props.openInAnki(noteId)
    } catch (err) {
      error.value = `Couldn't open Anki's browser: ${err instanceof Error ? err.message : String(err)}`
    } finally {
      opening.value = null
    }
  }

  const triggerText = computed(() =>
    props.modelValue
      ? `Target: “${props.modelValue.label}” (picked)`
      : `Target: ${props.autoLabel}`,
  )
</script>

<template>
  <div ref="rootRef" class="picker">
    <button
      type="button"
      class="picker-trigger"
      :class="{ warning: !modelValue && autoWarning, picked: !!modelValue }"
      :title="'Choose which card to add to'"
      @click="open ? close() : openPicker()"
    >
      <span class="picker-trigger-text">{{ triggerText }}</span>
      <span class="picker-caret" aria-hidden="true">▾</span>
    </button>

    <div v-if="open" class="picker-pop" @keydown="onKeydown">
      <input
        ref="inputRef"
        v-model="query"
        class="picker-input"
        type="text"
        :placeholder="`Search ${deck || 'all decks'} (${noteType})…`"
        spellcheck="false"
      />
      <ul ref="listRef" class="picker-list" role="listbox">
        <li
          data-index="0"
          role="option"
          class="picker-item auto"
          :class="{ hl: highlighted === 0, chosen: !modelValue }"
          :aria-selected="!modelValue"
          @mouseenter="highlighted = 0"
          @click="choose(0)"
        >
          <span class="picker-row">
            <span class="picker-front">Newest card (automatic)</span>
            <button
              v-if="autoNoteId !== null"
              type="button"
              class="picker-browse"
              :disabled="opening === autoNoteId"
              title="Show this card and its fields in Anki's browser"
              aria-label="Show in Anki's browser"
              @click.stop="showInAnki(autoNoteId)"
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M9 2h5v5M14 2 7.5 8.5M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5"
                />
              </svg>
            </button>
          </span>
          <span class="picker-meta" :class="{ warning: autoWarning }">{{ autoLabel }}</span>
        </li>
        <li
          v-for="(note, i) in results"
          :key="note.noteId"
          :data-index="i + 1"
          role="option"
          class="picker-item"
          :class="{ hl: highlighted === i + 1, chosen: modelValue?.noteId === note.noteId }"
          :aria-selected="modelValue?.noteId === note.noteId"
          @mouseenter="highlighted = i + 1"
          @click="choose(i + 1)"
        >
          <span class="picker-row">
            <span class="picker-front">{{ frontOf(note) }}</span>
            <span class="picker-age">{{ ageOf(note) }}</span>
            <button
              type="button"
              class="picker-browse"
              :disabled="opening === note.noteId"
              title="Show this card and its fields in Anki's browser"
              aria-label="Show in Anki's browser"
              @click.stop="showInAnki(note.noteId)"
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M9 2h5v5M14 2 7.5 8.5M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5"
                />
              </svg>
            </button>
          </span>
          <span v-if="sentenceOf(note)" class="picker-meta">{{ sentenceOf(note) }}</span>
        </li>
        <li v-if="loading && results.length === 0" class="picker-status">Searching…</li>
        <li v-else-if="error" class="picker-status error">{{ error }}</li>
        <li v-else-if="!loading && results.length === 0" class="picker-status">
          No matching cards{{ deck ? ` in ${deck}` : '' }}.
        </li>
      </ul>
      <div class="picker-foot">↑↓ to move · Enter to choose · Esc to close</div>
    </div>
  </div>
</template>

<style scoped>
  /* "Show in Anki" button at the end of a row; it doesn't choose the card. */
  .picker-browse {
    flex: none;
    width: 24px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: 1px solid transparent;
    border-radius: 4px;
    background: transparent;
    color: #8a95a8;
    cursor: pointer;
  }

  .picker-browse svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .picker-browse:hover:not(:disabled),
  .picker-browse:focus-visible {
    color: #e9edf2;
    border-color: #3a4352;
    background: #2a313c;
  }

  .picker-browse:disabled {
    opacity: 0.5;
    cursor: progress;
  }

  .picker {
    position: relative;
    min-width: 0;
  }

  .picker-trigger {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    background: #161b22;
    border: 1px solid #2a303a;
    color: #8ab4d4;
    padding: 5px 10px;
    border-radius: 6px;
    font-size: 0.95em;
    cursor: pointer;
    text-align: left;
  }

  .picker-trigger:hover {
    border-color: #5a9aca;
  }

  .picker-trigger.warning {
    color: #c9a054;
  }

  .picker-trigger.picked {
    color: #3ddc97;
    border-color: #2c5a49;
  }

  .picker-trigger-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .picker-caret {
    flex: none;
    font-size: 0.8em;
    opacity: 0.8;
  }

  .picker-pop {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    width: min(460px, 90vw);
    background: #12171e;
    border: 1px solid #2a303a;
    border-radius: 8px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    display: flex;
    flex-direction: column;
    z-index: 40;
    overflow: hidden;
  }

  .picker-input {
    margin: 8px;
    background: #0c0f14;
    border: 1px solid #1f252e;
    color: #e9edf2;
    padding: 8px 10px;
    border-radius: 6px;
    font-size: 0.95em;
  }

  .picker-input:focus {
    outline: none;
    border-color: #5a9aca;
  }

  .picker-list {
    list-style: none;
    margin: 0;
    padding: 0 0 4px;
    max-height: min(360px, 50vh);
    overflow-y: auto;
  }

  .picker-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 7px 12px;
    cursor: pointer;
    border-left: 3px solid transparent;
  }

  .picker-item.hl {
    background: #1c2430;
  }

  .picker-item.chosen {
    border-left-color: #3ddc97;
  }

  .picker-item.auto {
    border-bottom: 1px solid #1f252e;
  }

  .picker-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  /* Age (and the browse button) sit at the right end of the row. */
  .picker-age,
  .picker-front + .picker-browse {
    margin-left: auto;
  }

  .picker-front {
    color: #e9edf2;
    font-size: 1.05em;
  }

  .picker-age {
    flex: none;
    color: #7e8898;
    font-size: 0.8em;
  }

  .picker-meta {
    color: #7e8898;
    font-size: 0.85em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .picker-meta.warning {
    color: #c9a054;
    white-space: normal;
  }

  .picker-status {
    padding: 10px 12px;
    color: #7e8898;
    font-size: 0.9em;
  }

  .picker-status.error {
    color: #ef4444;
  }

  .picker-foot {
    border-top: 1px solid #1f252e;
    padding: 5px 12px;
    color: #5f6878;
    font-size: 0.75em;
  }
</style>
