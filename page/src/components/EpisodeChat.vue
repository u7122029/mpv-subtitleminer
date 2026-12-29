<script setup lang="ts">
  // Asking for the AI help in a chat app: copy the prompt out, paste the reply back in.
  import { computed, ref } from 'vue'
  import type { EpisodeMining } from '../composables/useEpisodeMining'

  const props = defineProps<{ mining: EpisodeMining; title: string }>()
  // Kept by the page, as this is hidden while a reply is applied and that can fail.
  const reply = defineModel<string>('reply', { required: true })
  const emit = defineEmits<{ (e: 'apply'): void }>()

  const prompt = computed(() => props.mining.chatPrompt())
  const size = computed(() => Math.max(1, Math.round(prompt.value.length / 1000)))
  /** The prompt last copied, which may be out of date once the options change. */
  const copied = ref('')
  const copyFailed = ref(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt.value)
      copied.value = prompt.value
      copyFailed.value = false
    } catch {
      copyFailed.value = true
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([prompt.value], { type: 'text/plain' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${props.title.replace(/[\\/:*?"<>|]/g, '_') || 'episode'} - AI prompt.txt`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
  }
</script>

<template>
  <section class="chat" aria-label="Ask your own chat">
    <div>
      <strong>1. Paste this into a new chat</strong>
      <div class="row">
        <button class="btn primary" type="button" @click="copy">
          {{ copied === prompt ? 'Copied' : 'Copy prompt' }}
        </button>
        <button class="btn" type="button" @click="download">Download as a file</button>
        <small>Instructions included. About {{ size }},000 characters.</small>
      </div>
      <small v-if="copyFailed" class="failed" role="alert"
        >The browser didn't allow copying. Download the file instead.</small
      >
    </div>
    <label>
      <strong>2. Paste the whole reply here</strong>
      <textarea v-model="reply" rows="3" spellcheck="false"></textarea>
    </label>
    <button
      class="btn primary apply"
      type="button"
      :disabled="!reply.trim()"
      @click="emit('apply')"
    >
      Apply reply
    </button>
  </section>
</template>

<style scoped src="../styles/buttons.css"></style>
<style scoped>
  .chat {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 12px;
    background: #12171e;
    border: 1px solid #1f252e;
    border-radius: 6px;
  }

  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
  }

  label {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  textarea {
    padding: 8px;
    background: #11151b;
    border: 1px solid #2a303a;
    border-radius: 6px;
    color: #e9edf2;
    font: inherit;
    resize: vertical;
  }

  small {
    color: #9aa4b2;
  }

  .failed {
    color: #c9a054;
  }

  .apply {
    align-self: flex-start;
  }
</style>
