import { ref, watch, onBeforeUnmount, type Ref } from 'vue'
import type { AnkiSettings } from '../types/settings'
import { sentenceCandidates, type NoteInfo } from '../services/ankiConnect'

function key(text: string) {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim()
}

function sentences(note: NoteInfo, config: AnkiSettings) {
  const found = new Set<string>()
  const read = (html: string) => {
    const template = document.createElement('template')
    template.innerHTML = html
    template.content.querySelectorAll('rt,rp,script,style').forEach((n) => n.remove())
    const text = key(template.content.textContent ?? '')
    if (text) found.add(text)
  }
  const { word, sentence } = config
  if (note.modelName === word.noteType) {
    const main = note.fields[word.sentenceField]?.value ?? ''
    for (const part of main.split(/<br\s*\/?>/i)) read(part)
    const extra = note.fields[word.extraExamplesField]?.value
    if (extra) {
      const template = document.createElement('template')
      template.innerHTML = extra
      template.content.querySelectorAll('.ex-sentence').forEach((n) => read(n.innerHTML))
    }
  }
  if (note.modelName === sentence.noteType) read(note.fields[sentence.primaryField]?.value ?? '')
  return found
}

export function useMined(
  config: Ref<AnkiSettings>,
  file: Ref<string>,
  lines: Ref<string[]>,
  visible: Ref<boolean>,
): {
  marked: (line: string) => boolean
  duplicate: (line: string, refresh: boolean, exclude?: number) => Promise<boolean>
  changed: (note: NoteInfo) => void
} {
  // Only keep the current video's window. Multiple notes can contain the same sentence.
  const matches = ref(new Map<string, Set<number>>())
  let controller = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  let running = false
  let revision = 0
  async function lookup(batch: string[]) {
    const version = revision
    const { word, sentence } = config.value
    const hits = new Map(batch.map((text) => [text, new Set<number>()]))
    for (const scope of [word, sentence]) {
      if (
        !scope.noteType ||
        !('primaryField' in scope
          ? scope.primaryField
          : scope.sentenceField || scope.extraExamplesField)
      )
        continue
      const fields =
        'primaryField' in scope
          ? [scope.primaryField]
          : [scope.sentenceField, scope.extraExamplesField]
      for await (const notes of sentenceCandidates(
        scope.noteType,
        scope.deck,
        fields,
        batch,
        controller.signal,
      )) {
        if (version !== revision) return
        for (const note of notes) {
          if (!note.fields) continue
          for (const text of sentences(note, config.value)) hits.get(text)?.add(note.noteId)
        }
      }
    }
    if (version === revision) for (const [text, ids] of hits) matches.value.set(text, ids)
  }
  function schedule(delay = 350) {
    clearTimeout(timer)
    if (visible.value && !controller.signal.aborted) timer = setTimeout(() => void scan(), delay)
  }
  async function scan() {
    if (running || !visible.value) return
    const wanted = new Set(lines.value.map(key).filter(Boolean))
    for (const text of matches.value.keys()) if (!wanted.has(text)) matches.value.delete(text)
    const missing = [...wanted].filter((text) => !matches.value.has(text))
    if (!missing.length) return
    running = true
    let retry = 80
    try {
      await lookup(missing.slice(0, 16))
    } catch {
      retry = 15000
    } finally {
      running = false
      schedule(retry)
    }
  }
  watch(
    [file, config],
    () => {
      revision++
      controller.abort()
      controller = new AbortController()
      matches.value.clear()
      schedule()
    },
    { deep: true },
  )
  watch([lines, visible], () => schedule(), { immediate: true })
  onBeforeUnmount(() => {
    clearTimeout(timer)
    controller.abort()
  })
  const marked = (line: string) => !!matches.value.get(key(line))?.size
  return {
    marked,
    async duplicate(line, refresh, exclude) {
      const text = key(line)
      if (!text) return false
      if (refresh || !matches.value.has(text)) await lookup([text])
      return Array.from(matches.value.get(text) ?? []).some((id) => id !== exclude)
    },
    changed(note) {
      revision++
      for (const ids of matches.value.values()) ids.delete(note.noteId)
      for (const text of sentences(note, config.value)) {
        if (!matches.value.has(text)) matches.value.set(text, new Set())
        matches.value.get(text)?.add(note.noteId)
      }
      schedule()
    },
  }
}
