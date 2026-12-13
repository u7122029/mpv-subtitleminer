<script setup lang="ts">
  import { computed, ref, watch } from 'vue'
  import * as anki from '../services/ankiConnect'
  import { renderCardTemplate } from '../utils/ankiTemplate'

  interface ModelLook {
    templates: { name: string; front: string; back: string }[]
    css: string
  }

  const props = defineProps<{
    noteType: string
    fields: Record<string, string>
    /** Fields the miner writes, listed under the preview. */
    mappedFields?: { label: string; field: string }[]
    tags?: string[]
  }>()

  // Templates/CSS rarely change while the settings modal is open; cache per
  // note type so flipping between note types doesn't refetch every time.
  const lookCache = new Map<string, ModelLook>()

  const look = ref<ModelLook | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const templateIndex = ref(0)
  const side = ref<'front' | 'back'>('back')
  const nightMode = ref(false)

  async function loadLook(noteType: string) {
    look.value = null
    error.value = null
    loading.value = false
    templateIndex.value = 0
    if (!noteType) return

    const cached = lookCache.get(noteType)
    if (cached) {
      look.value = cached
      return
    }

    loading.value = true
    try {
      const [templates, styling] = await Promise.all([
        anki.getModelTemplates(noteType),
        anki.getModelStyling(noteType),
      ])
      const result: ModelLook = {
        templates: Object.entries(templates).map(([name, t]) => ({
          name,
          front: t.Front,
          back: t.Back,
        })),
        css: styling.css,
      }
      lookCache.set(noteType, result)
      // Ignore a late response for a note type that is no longer selected.
      if (props.noteType === noteType) look.value = result
    } catch (err) {
      if (props.noteType === noteType) {
        error.value = err instanceof Error ? err.message : 'Failed to load card templates'
      }
    } finally {
      if (props.noteType === noteType) loading.value = false
    }
  }

  watch(
    () => props.noteType,
    (noteType) => void loadLook(noteType),
    { immediate: true },
  )

  const srcdoc = computed(() => {
    const current = look.value?.templates[templateIndex.value]
    if (!look.value || !current) return ''

    const special = {
      Tags: (props.tags ?? []).join(' '),
      Type: props.noteType,
      Deck: 'Preview',
      Subdeck: 'Preview',
      Card: current.name,
    }
    const front = renderCardTemplate(current.front, {
      fields: props.fields,
      side: 'front',
      special,
    })
    const html =
      side.value === 'front'
        ? front
        : renderCardTemplate(current.back, {
            fields: props.fields,
            side: 'back',
            frontSide: front,
            special,
          })

    const night = nightMode.value
    const base = night
      ? 'html,body{background:#2c2c2c;color:#fff}'
      : 'html,body{background:#fff;color:#000}'
    const bodyClass = `card card${templateIndex.value + 1}${night ? ' nightMode night_mode' : ''}`

    return (
      '<!doctype html><html' +
      (night ? ' class="night-mode"' : '') +
      '><head><meta charset="utf-8">' +
      `<style>html,body{margin:0}body{padding:12px}${base}</style>` +
      `<style>${look.value.css}</style>` +
      `</head><body class="${bodyClass}"><div id="qa">${html}</div></body></html>`
    )
  })
</script>

<template>
  <div class="note-preview">
    <div v-if="loading" class="preview-status">Loading card templates…</div>
    <div v-else-if="error" class="preview-status error">{{ error }}</div>
    <template v-else-if="look">
      <div class="preview-toolbar">
        <div v-if="look.templates.length > 1" class="seg">
          <button
            v-for="(t, i) in look.templates"
            :key="t.name"
            type="button"
            :class="{ active: templateIndex === i }"
            @click="templateIndex = i"
          >
            {{ t.name }}
          </button>
        </div>
        <div class="seg">
          <button type="button" :class="{ active: side === 'front' }" @click="side = 'front'">
            Front
          </button>
          <button type="button" :class="{ active: side === 'back' }" @click="side = 'back'">
            Back
          </button>
        </div>
        <label class="night-toggle">
          <input v-model="nightMode" type="checkbox" />
          Night mode
        </label>
      </div>

      <div class="frame-wrap">
        <iframe
          class="preview-frame"
          title="Card preview"
          sandbox="allow-scripts"
          :srcdoc="srcdoc"
        ></iframe>
      </div>

      <p v-if="mappedFields && mappedFields.length" class="legend">
        Filled by the miner:
        <span v-for="(m, i) in mappedFields" :key="m.label">
          {{ m.label }} → <em>{{ m.field }}</em><template v-if="i < mappedFields.length - 1"
            >,
          </template>
        </span>
      </p>
      <p v-else class="legend">No fields mapped yet: the miner won't change this card.</p>
    </template>
  </div>
</template>

<style scoped>
  .note-preview {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .preview-status {
    color: #7e8898;
    font-size: 0.9em;
    padding: 10px;
    border: 1px dashed #1f252e;
    border-radius: 6px;
  }

  .preview-status.error {
    color: #ef4444;
  }

  .preview-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .seg {
    display: inline-flex;
    border: 1px solid #1f252e;
    border-radius: 6px;
    overflow: hidden;
  }

  .seg button {
    background: #0c0f14;
    color: #cfd7e3;
    border: none;
    padding: 5px 10px;
    font-size: 0.85em;
    cursor: pointer;
  }

  .seg button + button {
    border-left: 1px solid #1f252e;
  }

  .seg button.active {
    background: #1f2a3a;
    color: #e9edf2;
  }

  .night-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: #7e8898;
    font-size: 0.85em;
    margin-left: auto;
  }

  .frame-wrap {
    resize: vertical;
    overflow: hidden;
    height: 380px;
    min-height: 160px;
    border: 1px solid #1f252e;
    border-radius: 6px;
  }

  .preview-frame {
    display: block;
    width: 100%;
    height: 100%;
    border: none;
    background: #fff;
  }

  .legend {
    margin: 0;
    color: #7e8898;
    font-size: 0.85em;
  }

  .legend em {
    color: #cfd7e3;
    font-style: normal;
  }
</style>
