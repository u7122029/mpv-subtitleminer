<script setup lang="ts">
  // One line under a note-type picker pointing at the bundled note type made for that
  // workflow: a link to its docs, and a button to install it or switch to it.
  import { computed } from 'vue'

  const props = defineProps<{
    name: string
    docsUrl: string
    /** Text of the second docs link, e.g. "fields and Yomitan setup". */
    docsLabel: string
    installed: boolean
    /** Card style version installed in Anki: null if from before versions, undefined if unknown. */
    styleVersion?: number | null
    /** Card style version the page would install. */
    bundledStyleVersion: number
    selected: boolean
    installing: boolean
  }>()

  const emit = defineEmits<{ install: []; use: [] }>()

  const outdated = computed(
    () =>
      props.installed &&
      props.styleVersion !== undefined &&
      (props.styleVersion === null || props.styleVersion < props.bundledStyleVersion),
  )
</script>

<template>
  <p class="suggestion">
    <span v-if="selected">Using the ready-made note type</span>
    <span v-else>Ready-made note type for this:</span>
    <strong>{{ name }}</strong>
    <span class="sep">·</span>
    <a :href="docsUrl" target="_blank" rel="noopener noreferrer">{{ docsLabel }}</a>
    <template v-if="installed && typeof styleVersion === 'number' && !outdated">
      <span class="sep">·</span>
      <span title="Version of the installed card templates and styling">
        card style v{{ styleVersion }}
      </span>
    </template>
    <template v-if="outdated">
      <span class="sep">·</span>
      <button
        type="button"
        :disabled="installing"
        :title="`Installed: ${styleVersion === null ? 'an unversioned style' : `card style v${styleVersion}`}. Updates the card templates and styling.`"
        @click="emit('install')"
      >
        {{ installing ? 'Updating…' : `Update card style to v${bundledStyleVersion}` }}
      </button>
    </template>
    <template v-if="!installed">
      <span class="sep">·</span>
      <button
        type="button"
        :disabled="installing"
        title="Creates the note type in Anki through AnkiConnect (nothing to download)"
        @click="emit('install')"
      >
        {{ installing ? 'Installing…' : 'Install in Anki' }}
      </button>
    </template>
    <template v-else-if="!selected">
      <span class="sep">·</span>
      <button type="button" @click="emit('use')">Use it</button>
    </template>
    <span v-if="!selected" class="any">Any other note type works too: map its fields below.</span>
  </p>
</template>

<style scoped>
  .suggestion {
    grid-column: 1 / -1;
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 6px;
    color: #7e8898;
    font-size: 0.9em;
  }

  a {
    color: #8ab4f8;
  }

  strong {
    color: #cfd7e3;
    font-weight: 600;
  }

  .sep {
    color: #4f596b;
  }

  button {
    border: 1px solid #2f3846;
    background: #232934;
    color: #e9edf2;
    padding: 2px 8px;
    border-radius: 5px;
    font-size: 0.95em;
    cursor: pointer;
  }

  button:hover:not(:disabled) {
    background: #2e3643;
  }

  button:disabled {
    opacity: 0.5;
    cursor: progress;
  }

  .any {
    flex-basis: 100%;
  }
</style>
