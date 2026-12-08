<script setup lang="ts">
  import { computed, ref } from 'vue'
  import { suggestYomitanMarker } from '../utils/yomitanMarkers'

  const props = defineProps<{
    noteType: string
    fields: string[]
    /** Note fields this app writes, mapped to the setting that writes them. */
    appFields: Record<string, string>
    /**
     * App-written field that Yomitan should still fill: the app rewrites the sentence
     * but keeps Yomitan's bold on the looked-up word.
     */
    sharedField?: string
  }>()

  type Row =
    | { field: string; kind: 'app'; label: string }
    | { field: string; kind: 'yomitan'; marker: string; note?: string }
    | { field: string; kind: 'none' }

  const rows = computed<Row[]>(() =>
    props.fields.map((field) => {
      const label = props.appFields[field]
      const suggestion = suggestYomitanMarker(field)
      if (label && field === props.sharedField && suggestion) {
        return {
          field,
          kind: 'yomitan',
          marker: suggestion.marker,
          note: 'The app then swaps in the full subtitle line, keeping the bold word.',
        }
      }
      if (label) return { field, kind: 'app', label }
      return suggestion
        ? { field, kind: 'yomitan', marker: suggestion.marker }
        : { field, kind: 'none' }
    }),
  )

  const copied = ref<string | null>(null)
  let copiedTimer: ReturnType<typeof setTimeout> | undefined

  async function copy(field: string, marker: string, e: MouseEvent) {
    // Read before awaiting: currentTarget is cleared once the event finishes dispatching.
    const input = (e.currentTarget as HTMLElement | null)?.previousElementSibling
    try {
      await navigator.clipboard.writeText(marker)
    } catch {
      // Clipboard API unavailable: select the text (the input before the button) for Ctrl+C.
      if (input instanceof HTMLInputElement) input.select()
      return
    }
    copied.value = field
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => (copied.value = null), 1500)
  }

  const selectAll = (e: Event) => (e.target as HTMLInputElement).select()
</script>

<template>
  <div class="guide">
    <p class="guide-intro">
      In Yomitan, open <b>Settings → Anki → Configure Anki card format</b>, choose the
      <b>{{ noteType }}</b> note type for terms, then fill in each field as below.
    </p>
    <div class="guide-table">
      <div v-for="row in rows" :key="row.field" class="guide-row">
        <span class="guide-field">{{ row.field }}</span>
        <template v-if="row.kind === 'yomitan'">
          <input class="guide-marker" type="text" readonly :value="row.marker" @focus="selectAll" />
          <button class="guide-copy" type="button" @click="(e) => copy(row.field, row.marker, e)">
            {{ copied === row.field ? 'Copied' : 'Copy' }}
          </button>
          <span v-if="row.note" class="guide-note">{{ row.note }}</span>
        </template>
        <span v-else-if="row.kind === 'app'" class="guide-note app">
          Leave empty in Yomitan: filled by this app ({{ row.label }})
        </span>
        <span v-else class="guide-note">Leave empty, or pick a marker with Yomitan's ▼ button</span>
      </div>
    </div>
    <p class="guide-intro">
      Pitch accent needs a pitch-accent dictionary installed in Yomitan, and word audio needs an
      audio source enabled in Yomitan's Audio settings.
    </p>
  </div>
</template>

<style scoped>
  .guide {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .guide-intro {
    margin: 0;
    color: #7e8898;
    font-size: 0.85em;
  }

  .guide-intro b {
    color: #cfd7e3;
    font-weight: 600;
  }

  .guide-table {
    display: flex;
    flex-direction: column;
    border: 1px solid #1f252e;
    border-radius: 6px;
    overflow: hidden;
  }

  .guide-row {
    display: grid;
    grid-template-columns: minmax(110px, 30%) 1fr auto;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    min-width: 0;
  }

  .guide-row + .guide-row {
    border-top: 1px solid #1f252e;
  }

  .guide-field {
    color: #cfd7e3;
    font-size: 0.9em;
    overflow-wrap: anywhere;
  }

  .guide-marker {
    background: #0c0f14;
    border: 1px solid #1f252e;
    color: #e9edf2;
    padding: 5px 8px;
    border-radius: 6px;
    font-family: ui-monospace, Consolas, monospace;
    font-size: 0.85em;
    min-width: 0;
    width: 100%;
  }

  .guide-copy {
    background: #1c222c;
    border: 1px solid #2a303a;
    color: #cfd7e3;
    padding: 4px 10px;
    border-radius: 6px;
    font-size: 0.85em;
    cursor: pointer;
    min-width: 64px;
  }

  .guide-copy:hover {
    background: #252c38;
  }

  .guide-note {
    grid-column: 2 / -1;
    color: #7e8898;
    font-size: 0.85em;
  }

  .guide-note.app {
    color: #3ddc97;
  }
</style>
