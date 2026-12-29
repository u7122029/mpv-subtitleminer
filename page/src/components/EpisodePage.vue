<script setup lang="ts">
  // The full-window page for mining a whole episode: options, what was found, and adding
  // it to Anki. The work itself carries on in useEpisodeMining if this is closed.
  import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
  import type { EpisodeMining } from '../composables/useEpisodeMining'
  import { AI_PROVIDERS, loadApiKey, providerOf, storeApiKey } from '../services/aiProviders'
  import type { AiProvider, EpisodeSettings } from '../types/settings'
  import EpisodeChat from './EpisodeChat.vue'
  import type { Finding } from '../utils/episode'

  const props = defineProps<{
    mining: EpisodeMining
    options: EpisodeSettings
    title: string
    decks: string[]
    /** Fields of the sentence note type, for AI explanations. */
    sentenceFields: string[]
    connected: boolean
  }>()
  const emit = defineEmits<{
    (e: 'change', value: Partial<EpisodeSettings>): void
    (e: 'close'): void
    (e: 'browse', noteIds: number[]): void
  }>()

  const {
    phase,
    progress,
    findings,
    selected,
    deck,
    error,
    warnings,
    result,
    outdated,
    chatReady,
    notice,
  } = props.mining
  const working = computed(() => phase.value === 'searching' || phase.value === 'adding')

  function setDeckMode(deckMode: EpisodeSettings['deckMode']) {
    emit('change', { deckMode })
    props.mining.resetDeck()
  }
  function chooseDeck(name: string) {
    emit('change', { deck: name })
    deck.value = name
  }

  const provider = computed(() => providerOf(props.options))
  const apiKey = ref('')
  watch(provider, (id) => (apiKey.value = loadApiKey(id)), { immediate: true })
  const wantsAi = computed(() => props.options.ai || props.options.aiCheck)
  const missingKey = computed(
    () => wantsAi.value && !apiKey.value.trim() && !['chat', 'local'].includes(provider.value),
  )
  const useChat = () => emit('change', { aiProvider: 'chat' })
  const saveKey = () => storeApiKey(provider.value, apiKey.value)

  const chatReply = ref('')
  async function applyChatReply() {
    if (await props.mining.applyChatReply(chatReply.value)) chatReply.value = ''
  }

  // ── The list ──────────────────────────────────────────────────────────────────────────
  type Kind = 'all' | Finding['kind'] | 'flagged'
  const kind = ref<Kind>('all')
  const query = ref('')
  const order = ref<'episode' | 'count' | 'rank'>('episode')
  const kinds: { id: Kind; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'word', label: 'Words' },
    { id: 'expression', label: 'Expressions' },
    { id: 'sentence', label: 'AI picks' },
    { id: 'flagged', label: 'Flagged by AI' },
  ]
  const flagOf = (f: Finding) => (f.kind === 'sentence' ? undefined : f.flagged)
  const isKind = (f: Finding, id: Kind) =>
    id === 'all' || (id === 'flagged' ? flagOf(f) !== undefined : f.kind === id)
  const countOf = (id: Kind) => findings.value.filter((f) => isKind(f, id)).length

  const searchable = (f: Finding) =>
    f.kind === 'sentence'
      ? `${f.text} ${f.highlight.phrase} ${f.highlight.meaning}`
      : `${f.term} ${f.reading} ${f.meaning} ${f.line.text}`
  const shown = computed(() => {
    const text = query.value.trim().toLowerCase()
    const list = findings.value.filter(
      (f) => isKind(f, kind.value) && (!text || searchable(f).toLowerCase().includes(text)),
    )
    const rank = (f: Finding) => (f.kind === 'sentence' ? null : f.rank) ?? Infinity
    const count = (f: Finding) => (f.kind === 'sentence' ? 1 : f.count)
    if (order.value === 'count') list.sort((a, b) => count(b) - count(a))
    // Compared rather than subtracted: words without a rank are all Infinity.
    if (order.value === 'rank')
      list.sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) < rank(b) ? -1 : 1))
    return list
  })
  // Ticking many at once leaves out flagged words, except from their own list.
  const bulk = computed(() =>
    kind.value === 'flagged' ? shown.value : shown.value.filter((f) => flagOf(f) === undefined),
  )
  const allShown = computed(
    () => bulk.value.length > 0 && bulk.value.every((f) => selected.value.has(f.id)),
  )

  function toggle(id: string) {
    const next = new Set(selected.value)
    if (!next.delete(id)) next.add(id)
    selected.value = next
  }
  function toggleShown() {
    const next = new Set(selected.value)
    for (const f of bulk.value) {
      if (allShown.value) next.delete(f.id)
      else next.add(f.id)
    }
    selected.value = next
  }

  /** The line split around the word, to highlight it. */
  function parts(f: Finding): [string, string, string] {
    const [text, at, length] =
      f.kind === 'sentence'
        ? [f.text, f.text.indexOf(f.highlight.phrase), f.highlight.phrase.length]
        : [f.line.text, f.offset, f.surface.length]
    if (at === -1) return [text, '', '']
    return [text.slice(0, at), text.slice(at, at + length), text.slice(at + length)]
  }

  const start = () => (props.options.review ? props.mining.search() : props.mining.searchAndAdd())

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.defaultPrevented) emit('close')
  }
  onMounted(() => window.addEventListener('keydown', onKeydown))
  onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div class="episode-page" role="dialog" aria-label="Mine episode">
      <header>
        <h2>Mine episode</h2>
        <span class="title">{{ title }}</span>
        <button class="btn ghost close" type="button" @click="emit('close')">
          {{ working ? 'Hide' : 'Close' }}
        </button>
      </header>

      <div class="body">
        <fieldset class="options" :disabled="working">
          <div class="group">
            <strong>Add to</strong>
            <label>
              <input
                type="radio"
                name="deck-mode"
                :checked="options.deckMode === 'new'"
                @change="setDeckMode('new')"
              />
              New deck named after the video
            </label>
            <input
              v-if="options.deckMode === 'new'"
              v-model="deck"
              type="text"
              aria-label="New deck name"
            />
            <label>
              <input
                type="radio"
                name="deck-mode"
                :checked="options.deckMode === 'existing'"
                @change="setDeckMode('existing')"
              />
              Existing deck
            </label>
            <select
              v-if="options.deckMode === 'existing'"
              :value="deck"
              aria-label="Existing deck"
              @change="chooseDeck(($event.target as HTMLSelectElement).value)"
            >
              <option value="">Select a deck…</option>
              <option v-for="name in decks" :key="name" :value="name">{{ name }}</option>
            </select>
          </div>

          <div class="group">
            <label class="stacked">
              <strong>A word is new if it's</strong>
              <select
                :value="options.newMeans"
                @change="
                  emit('change', {
                    newMeans: ($event.target as HTMLSelectElement)
                      .value as EpisodeSettings['newMeans'],
                  })
                "
              >
                <option value="any-deck">not in any deck</option>
                <option value="this-deck">not in the chosen deck</option>
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                :checked="options.review"
                @change="emit('change', { review: !options.review })"
              />
              Review the list before adding
            </label>
            <small v-if="!options.review"
              >Off: everything new is added at once, including names and any words split wrongly.
              The top bar gets a one-click button.</small
            >
          </div>

          <div class="group">
            <strong>Include</strong>
            <label>
              <input
                type="checkbox"
                :checked="options.expressions"
                @change="emit('change', { expressions: !options.expressions })"
              />
              Expressions, idioms and grammar in your dictionaries
            </label>
            <label>
              <input
                type="checkbox"
                :checked="options.media"
                @change="emit('change', { media: !options.media })"
              />
              Dialogue audio and screenshots (slower)
            </label>
          </div>

          <div class="group">
            <strong>AI</strong>
            <label>
              <input
                type="checkbox"
                :checked="options.aiCheck"
                @change="emit('change', { aiCheck: !options.aiCheck })"
              />
              Check the words
            </label>
            <small
              >Unticks names and words that were matched wrongly, and corrects readings. Slow with a
              local model.</small
            >
            <label>
              <input
                type="checkbox"
                :checked="options.ai"
                @change="emit('change', { ai: !options.ai })"
              />
              Pick lines to study
            </label>
            <small
              >Finds expressions, figures of speech and grammar in sentences good enough to make a
              card from, and explains them.</small
            >
            <template v-if="wantsAi">
              <label class="stacked">
                Service
                <select
                  :value="provider"
                  @change="
                    emit('change', {
                      aiProvider: ($event.target as HTMLSelectElement).value as AiProvider,
                    })
                  "
                >
                  <option v-for="(info, id) in AI_PROVIDERS" :key="id" :value="id">
                    {{ info.name }} ({{ info.company }})
                  </option>
                </select>
              </label>
              <template v-if="provider === 'local'">
                <small
                  >Sends the primary subtitles to your own llama.cpp server. Free, but slower, and
                  small models make more mistakes.</small
                >
                <label class="stacked">
                  Server address
                  <input
                    type="text"
                    :value="options.aiLocalUrl"
                    @change="
                      emit('change', { aiLocalUrl: ($event.target as HTMLInputElement).value })
                    "
                  />
                </label>
                <label class="stacked">
                  Model
                  <input
                    type="text"
                    :value="options.aiLocalModel"
                    placeholder="The loaded one"
                    @change="
                      emit('change', { aiLocalModel: ($event.target as HTMLInputElement).value })
                    "
                  />
                </label>
              </template>
              <small v-else-if="provider === 'chat'"
                >No API key needed. Find the words first, then copy a prompt into the chat app you
                already use and paste its reply back here.</small
              >
              <small v-else
                >Sends the primary subtitles to {{ AI_PROVIDERS[provider].company }} and costs money
                per episode.</small
              >
              <label v-if="provider !== 'chat'" class="stacked">
                {{ AI_PROVIDERS[provider].company }} API key
                <input
                  v-model="apiKey"
                  type="password"
                  autocomplete="off"
                  :placeholder="AI_PROVIDERS[provider].keyPlaceholder"
                  @change="saveKey"
                />
              </label>
              <small v-if="provider !== 'chat'">Stored unencrypted in this browser.</small>
              <button v-if="missingKey" class="btn inline" type="button" @click="useChat">
                No key? Use your own chat
              </button>
              <label v-if="options.ai" class="stacked">
                Field for explanations
                <select
                  :value="options.explanationField"
                  @change="
                    emit('change', {
                      explanationField: ($event.target as HTMLSelectElement).value,
                    })
                  "
                >
                  <option value="">Detect by name</option>
                  <option v-for="name in sentenceFields" :key="name" :value="name">
                    {{ name }}
                  </option>
                </select>
              </label>
            </template>
          </div>

          <button
            class="btn primary start"
            type="button"
            :disabled="working || !connected || !deck.trim()"
            @click="start"
          >
            {{ options.review ? 'Find new words' : 'Find and add all' }}
          </button>
          <small v-if="!connected">Connect to mpv first.</small>
        </fieldset>

        <section class="results">
          <div v-if="working" class="working" role="status">
            <span
              >{{ progress.label
              }}{{ progress.total ? ` · ${progress.done} of ${progress.total}` : '…' }}</span
            >
            <progress
              :max="progress.total || undefined"
              :value="progress.total ? progress.done : undefined"
            ></progress>
            <button class="btn" type="button" @click="mining.cancel">Cancel</button>
          </div>
          <p v-if="error" class="note error" role="alert">{{ error }}</p>
          <p v-for="warning in warnings" :key="warning" class="note warning">{{ warning }}</p>
          <div v-if="result" class="note" :class="result.stopped ? 'warning' : 'success'">
            <span>
              Added {{ result.noteIds.length }} card{{ result.noteIds.length === 1 ? '' : 's' }} to
              {{ result.deck }}.
              <template v-if="result.duplicates"
                >{{ result.duplicates }} were already in Anki.</template
              >
              {{ result.stopped }}
            </span>
            <button
              v-if="result.noteIds.length"
              class="btn inline"
              type="button"
              @click="emit('browse', result.noteIds)"
            >
              Browse
            </button>
            <details v-if="result.failures.length">
              <summary>{{ result.failures.length }} couldn't be added</summary>
              <ul>
                <li v-for="(failure, i) in result.failures" :key="i">
                  {{ failure.label }}: {{ failure.reason }}
                </li>
              </ul>
            </details>
          </div>
          <div v-if="missingKey && phase === 'ready' && findings.length" class="note">
            <span>No API key? Copy this list into the chat app you already use instead. </span>
            <button class="btn inline primary" type="button" @click="useChat">
              Use your own chat
            </button>
          </div>
          <p v-if="notice" class="note success" role="status">{{ notice }}</p>
          <EpisodeChat
            v-if="chatReady"
            v-model:reply="chatReply"
            :mining="mining"
            :title="title"
            @apply="applyChatReply"
          />
          <p v-if="outdated" class="note warning">
            The options changed since this search. Search again to apply them.
          </p>

          <template v-if="findings.length">
            <div class="toolbar">
              <div class="kinds">
                <button
                  v-for="k in kinds"
                  :key="k.id"
                  class="btn inline"
                  :class="{ primary: kind === k.id }"
                  :aria-pressed="kind === k.id"
                  type="button"
                  @click="kind = k.id"
                >
                  {{ k.label }} {{ countOf(k.id) }}
                </button>
              </div>
              <input v-model="query" type="search" placeholder="Filter" aria-label="Filter" />
              <select v-model="order" aria-label="Order">
                <option value="episode">Episode order</option>
                <option value="count">Most used in episode</option>
                <option value="rank">Most common overall</option>
              </select>
              <button class="btn inline" type="button" :disabled="working" @click="toggleShown">
                {{ allShown ? 'Deselect' : 'Select' }} {{ bulk.length }} shown
              </button>
            </div>
            <ul class="findings">
              <li v-for="f in shown" :key="f.id" :data-kind="f.kind">
                <label>
                  <input
                    type="checkbox"
                    :checked="selected.has(f.id)"
                    :disabled="working"
                    @change="toggle(f.id)"
                  />
                  <span class="term">
                    <template v-if="f.kind === 'sentence'">
                      <b>{{ f.highlight.phrase }}</b>
                      <small>{{ f.highlight.kind }}</small>
                    </template>
                    <template v-else>
                      <b>{{ f.term }}</b>
                      <small v-if="f.reading && f.reading !== f.term">{{ f.reading }}</small>
                      <small v-if="f.kind === 'expression'">expression</small>
                      <small v-if="f.readingWas">AI corrected {{ f.readingWas }}</small>
                    </template>
                  </span>
                  <span class="detail">
                    <span class="line"
                      >{{ parts(f)[0] }}<mark>{{ parts(f)[1] }}</mark
                      >{{ parts(f)[2] }}</span
                    >
                    <span v-if="f.kind === 'sentence'" class="meaning"
                      >{{ f.highlight.meaning }}. {{ f.highlight.explanation }}</span
                    >
                    <span v-else class="meaning">{{ f.meaning }}</span>
                    <span v-if="flagOf(f) !== undefined" class="flag">AI: {{ flagOf(f) }}</span>
                  </span>
                  <span v-if="f.kind !== 'sentence'" class="stats">
                    <span title="Times in this episode">×{{ f.count }}</span>
                    <span v-if="f.rank" title="Rank in your frequency dictionary"
                      >#{{ f.rank }}</span
                    >
                  </span>
                </label>
              </li>
            </ul>
          </template>
          <p v-else-if="phase === 'ready' && !result" class="empty">Nothing new in this episode.</p>
          <p v-else-if="phase === 'idle' && !error" class="empty">
            Reads the whole subtitle track, so you don't need to play the video first. Needs the
            Yomitan API.
          </p>
        </section>
      </div>

      <footer v-if="findings.length">
        <span>{{ selected.size }} of {{ findings.length }} selected</span>
        <button
          class="btn primary add"
          type="button"
          :disabled="working || !selected.size || !deck.trim() || outdated"
          @click="mining.add"
        >
          Add {{ selected.size }} to {{ deck }}
        </button>
      </footer>
    </div>
  </Teleport>
</template>

<style scoped src="../styles/buttons.css"></style>
<style scoped>
  .episode-page {
    position: fixed;
    inset: 0;
    z-index: 30;
    background: #0b0e12;
    color-scheme: dark;
    display: flex;
    flex-direction: column;
  }

  header,
  footer {
    flex: none;
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 12px 24px;
    background: #12171e;
    border-bottom: 1px solid #1f252e;
  }

  header h2 {
    margin: 0;
  }

  .title {
    color: #9aa4b2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .close {
    margin-left: auto;
  }

  footer {
    justify-content: flex-end;
    border-top: 1px solid #1f252e;
    border-bottom: none;
  }

  .body {
    flex: 1;
    min-height: 0;
    display: flex;
  }

  .options {
    flex: none;
    width: 300px;
    margin: 0;
    padding: 18px;
    border: none;
    border-right: 1px solid #1f252e;
    background: #0f1318;
    display: flex;
    flex-direction: column;
    gap: 20px;
    overflow-y: auto;
  }

  .group {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .stacked {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  small {
    color: #9aa4b2;
  }

  input[type='text'],
  input[type='password'],
  input[type='search'],
  select {
    min-width: 0;
    padding: 6px 8px;
    background: #11151b;
    border: 1px solid #2a303a;
    border-radius: 6px;
    color: #e9edf2;
    font: inherit;
  }

  .results {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 18px 24px;
    overflow-y: auto;
  }

  .working {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .working progress {
    flex: 1;
    accent-color: #3ddc97;
  }

  .note {
    margin: 0;
    padding: 10px 12px;
    border-left: 3px solid #3ddc97;
    background: #12171e;
  }

  .note.warning {
    border-color: #c9a054;
  }

  .note.error {
    border-color: #ef4444;
  }

  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .kinds {
    display: flex;
    gap: 4px;
  }

  .findings {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  /* Rows out of view aren't laid out, so long lists stay quick. */
  .findings li {
    border-bottom: 1px solid #1f252e;
    content-visibility: auto;
    contain-intrinsic-size: auto 58px;
  }

  .findings label {
    display: grid;
    grid-template-columns: auto minmax(110px, 180px) 1fr auto;
    align-items: start;
    gap: 12px;
    padding: 8px 4px;
    cursor: pointer;
  }

  .findings label:hover {
    background: #12171e;
  }

  .term,
  .detail,
  .stats {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .term b {
    font-size: 1.15em;
  }

  .meaning,
  .stats {
    color: #9aa4b2;
    font-size: 0.9em;
  }

  .flag {
    color: #c9a054;
    font-size: 0.9em;
  }

  .stats {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  mark {
    background: none;
    color: #ff922b;
  }

  .empty {
    margin: auto;
    max-width: 44ch;
    text-align: center;
    color: #9aa4b2;
  }

  @media (max-width: 760px) {
    .body {
      flex-direction: column;
      overflow-y: auto;
    }

    .options {
      width: auto;
      border-right: none;
      overflow-y: visible;
    }

    .results {
      overflow-y: visible;
    }
  }
</style>
