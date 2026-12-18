<script setup lang="ts">
  import { onBeforeUnmount, reactive, ref } from 'vue'
  import * as anki from '../services/ankiConnect'
  import { mediaFilename, textSegments, type CardExample } from '../utils/cardExamples'

  const props = defineProps<{
    examples: CardExample[]
    /** 0-based example chosen to be overwritten, or null when not overwriting. */
    overwriteIndex: number | null
    /** 0-based example being deleted right now, or null. */
    deletingIndex: number | null
    busy: boolean
  }>()

  const emit = defineEmits<{
    (e: 'overwrite', index: number): void
    (e: 'delete', index: number): void
  }>()

  // Example whose Delete button was clicked once and now asks for confirmation.
  const confirmDelete = ref<number | null>(null)
  function onDelete(index: number) {
    if (confirmDelete.value !== index) {
      confirmDelete.value = index
      return
    }
    confirmDelete.value = null
    emit('delete', index)
  }

  const open = ref(false)
  const rootRef = ref<HTMLElement | null>(null)

  // Screenshots loaded from Anki's media folder, by filename (data URI, or '' if missing).
  const imageCache = reactive(new Map<string, string>())
  const playing = ref<string | null>(null)
  let audio: HTMLAudioElement | null = null

  const MIME: Record<string, string> = {
    webp: 'image/webp',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    avif: 'image/avif',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    opus: 'audio/ogg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    wav: 'audio/wav',
    flac: 'audio/flac',
  }
  const mimeOf = (name: string) =>
    MIME[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream'

  async function loadMedia(name: string): Promise<string> {
    const data = await anki.retrieveMediaFile(name)
    return data ? `data:${mimeOf(name)};base64,${data}` : ''
  }

  function loadImages() {
    for (const ex of props.examples) {
      for (const tag of ex.images) {
        const name = mediaFilename(tag)
        if (!name || imageCache.has(name)) continue
        imageCache.set(name, '')
        loadMedia(name)
          .then((uri) => imageCache.set(name, uri))
          .catch(() => imageCache.set(name, ''))
      }
    }
  }

  const imageSrc = (tag: string) => {
    const name = mediaFilename(tag)
    return name ? imageCache.get(name) : undefined
  }

  function stopAudio() {
    audio?.pause()
    audio = null
    playing.value = null
  }

  async function playAudio(tag: string) {
    const name = mediaFilename(tag)
    if (!name) return
    if (playing.value === tag) return stopAudio()
    stopAudio()
    playing.value = tag
    try {
      const uri = await loadMedia(name)
      if (playing.value !== tag || !uri) {
        if (playing.value === tag) playing.value = null
        return
      }
      audio = new Audio(uri)
      audio.onended = () => (playing.value = null)
      await audio.play()
    } catch {
      if (playing.value === tag) playing.value = null
    }
  }

  function onDocumentPointerDown(e: PointerEvent) {
    if (rootRef.value && !rootRef.value.contains(e.target as Node)) close()
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return
    // Only close the menu; don't also deselect the subtitle lines.
    e.preventDefault()
    close()
  }

  function toggle() {
    if (open.value) return close()
    open.value = true
    document.addEventListener('pointerdown', onDocumentPointerDown)
    document.addEventListener('keydown', onKeydown)
    loadImages()
  }

  function close() {
    open.value = false
    confirmDelete.value = null
    stopAudio()
    document.removeEventListener('pointerdown', onDocumentPointerDown)
    document.removeEventListener('keydown', onKeydown)
  }

  onBeforeUnmount(close)

  function choose(index: number) {
    emit('overwrite', index)
    close()
  }
</script>

<template>
  <div ref="rootRef" class="examples">
    <button
      type="button"
      class="examples-trigger"
      :class="{ active: overwriteIndex !== null }"
      :title="
        overwriteIndex !== null
          ? `Replace example #${overwriteIndex + 1} with this sentence. Click to see the card's examples.`
          : 'See the examples on this card, and pick one to replace with this sentence'
      "
      :aria-expanded="open"
      @click="toggle"
    >
      <template v-if="overwriteIndex !== null">Overwrite #{{ overwriteIndex + 1 }}</template>
      <template v-else>Examples ({{ examples.length }})</template>
      <span class="examples-caret" aria-hidden="true">▾</span>
    </button>

    <div v-if="open" class="examples-pop">
      <div class="examples-head">
        Examples on this card
        <span class="examples-hint"
          >Overwrite one with your selection, or delete it from the card</span
        >
      </div>
      <p v-if="examples.length === 0" class="examples-empty">This card has no examples yet.</p>
      <ol v-else class="examples-list">
        <li
          v-for="(ex, i) in examples"
          :key="i"
          class="example"
          :class="{ chosen: overwriteIndex === i }"
        >
          <span class="example-num">#{{ i + 1 }}</span>
          <div class="example-body">
            <div class="example-sentence">
              <template v-if="textSegments(ex.sentence).length > 0">
                <template v-for="(seg, s) in textSegments(ex.sentence)" :key="s">
                  <b v-if="seg.bold">{{ seg.text }}</b>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </template>
              <span v-else class="example-missing">(no sentence)</span>
            </div>
            <div v-if="textSegments(ex.translation).length > 0" class="example-translation">
              {{
                textSegments(ex.translation)
                  .map((seg) => seg.text)
                  .join('')
              }}
            </div>
            <div v-if="ex.audio.length > 0 || ex.images.length > 0" class="example-media">
              <button
                v-for="tag in ex.audio"
                :key="tag"
                type="button"
                class="example-play"
                :title="playing === tag ? 'Stop' : 'Play the audio'"
                @click="playAudio(tag)"
              >
                {{ playing === tag ? '■' : '▶' }} Audio
              </button>
              <template v-for="tag in ex.images" :key="tag">
                <img v-if="imageSrc(tag)" class="example-img" :src="imageSrc(tag)" alt="" />
                <span v-else class="example-img placeholder">Screenshot</span>
              </template>
            </div>
          </div>
          <div class="example-actions">
            <button
              type="button"
              class="example-overwrite"
              :disabled="busy || overwriteIndex === i || deletingIndex !== null"
              @click="choose(i)"
            >
              {{ overwriteIndex === i ? 'Chosen' : 'Overwrite' }}
            </button>
            <button
              type="button"
              class="example-delete"
              :class="{ confirm: confirmDelete === i }"
              :disabled="busy || deletingIndex !== null"
              :title="
                confirmDelete === i
                  ? 'Click again to delete this example from the card in Anki'
                  : 'Delete this example from the card'
              "
              @click="onDelete(i)"
              @blur="confirmDelete === i && (confirmDelete = null)"
            >
              {{ deletingIndex === i ? 'Deleting…' : confirmDelete === i ? 'Delete?' : 'Delete' }}
            </button>
          </div>
        </li>
      </ol>
    </div>
  </div>
</template>

<style scoped>
  .examples {
    position: relative;
    display: flex;
  }

  .examples-trigger {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: #161b22;
    color: #7e8898;
    border: none;
    border-left: 1px solid #2a303a;
    border-radius: 0 5px 5px 0;
    padding: 5px 10px;
    font-size: 0.85em;
    cursor: pointer;
    white-space: nowrap;
  }

  .examples-trigger:hover {
    color: #e9edf2;
  }

  .examples-trigger.active {
    background: #3a2f1c;
    color: #e0b25c;
  }

  .examples-caret {
    font-size: 0.85em;
    opacity: 0.8;
  }

  .examples-pop {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    width: min(520px, 90vw);
    max-height: min(440px, 60vh);
    display: flex;
    flex-direction: column;
    background: #12171e;
    border: 1px solid #2a303a;
    border-radius: 8px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    z-index: 40;
    overflow: hidden;
  }

  .examples-head {
    padding: 10px 12px 8px;
    border-bottom: 1px solid #1f252e;
    color: #e9edf2;
    font-weight: 600;
    font-size: 0.9em;
  }

  .examples-hint {
    display: block;
    margin-top: 2px;
    color: #7e8898;
    font-weight: normal;
    font-size: 0.9em;
  }

  .examples-empty {
    margin: 0;
    padding: 14px 12px;
    color: #7e8898;
  }

  .examples-list {
    list-style: none;
    margin: 0;
    padding: 4px 0;
    overflow-y: auto;
  }

  .example {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 8px 12px;
  }

  .example + .example {
    border-top: 1px solid #1a1f27;
  }

  .example.chosen {
    background: #221d14;
  }

  .example-num {
    flex: none;
    min-width: 2em;
    color: #7e8898;
    font-size: 0.85em;
    padding-top: 2px;
  }

  .example-body {
    flex: 1;
    min-width: 0;
  }

  .example-sentence {
    color: #e9edf2;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }

  .example-sentence b {
    color: #3ddc97;
  }

  .example-missing {
    color: #5c6574;
    font-style: italic;
  }

  .example-translation {
    margin-top: 2px;
    color: #8a95a8;
    font-size: 0.9em;
    overflow-wrap: anywhere;
  }

  .example-media {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 6px;
  }

  .example-play {
    background: #1b222c;
    border: 1px solid #2a303a;
    color: #8ab4d4;
    border-radius: 4px;
    padding: 2px 8px;
    font-size: 0.8em;
    cursor: pointer;
  }

  .example-play:hover {
    border-color: #5a9aca;
  }

  .example-img {
    height: 48px;
    max-width: 96px;
    object-fit: cover;
    border-radius: 4px;
    border: 1px solid #2a303a;
  }

  .example-img.placeholder {
    display: inline-flex;
    align-items: center;
    padding: 0 8px;
    width: auto;
    color: #5c6574;
    font-size: 0.75em;
  }

  .example-actions {
    flex: none;
    align-self: center;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .example-delete {
    background: #161b22;
    border: 1px solid #2a303a;
    color: #b07a7a;
    border-radius: 5px;
    padding: 4px 10px;
    font-size: 0.85em;
    cursor: pointer;
  }

  .example-delete:hover:not(:disabled) {
    border-color: #d46a6a;
    color: #e08a8a;
  }

  .example-delete.confirm {
    background: #3a1c1c;
    border-color: #d46a6a;
    color: #ff9b9b;
  }

  .example-delete:disabled {
    opacity: 0.6;
    cursor: progress;
  }

  .example-overwrite {
    background: #161b22;
    border: 1px solid #2a303a;
    color: #e0b25c;
    border-radius: 5px;
    padding: 4px 10px;
    font-size: 0.85em;
    cursor: pointer;
  }

  .example-overwrite:hover:not(:disabled) {
    border-color: #e0b25c;
  }

  .example-overwrite:disabled {
    color: #7e8898;
    cursor: default;
  }
</style>
