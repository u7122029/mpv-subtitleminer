import { ref, shallowRef, watch, type Ref } from 'vue'
import type { NoteInfo } from '../services/ankiConnect'

export function useTargetSearch(
  open: Ref<boolean>,
  query: Ref<string>,
  scope: { noteType: string; deck: string },
  search: (model: string, deck: string, query: string) => Promise<NoteInfo[]>,
): {
  results: Ref<NoteInfo[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  highlighted: Ref<number>
} {
  const results = shallowRef<NoteInfo[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  const highlighted = ref(0)
  watch(
    [open, query, () => scope.noteType, () => scope.deck],
    ([visible, text, model, deck], previous, onCleanup) => {
      results.value = []
      highlighted.value = text ? 1 : 0
      error.value = null
      loading.value = visible
      if (!visible) return
      let current = true
      const run = async () => {
        try {
          const notes = await search(model, deck, text)
          if (current) results.value = notes
        } catch (err) {
          if (current) error.value = err instanceof Error ? err.message : 'Search failed'
        } finally {
          if (current) loading.value = false
        }
      }
      const timer = previous[0] ? setTimeout(() => void run(), 250) : undefined
      onCleanup(() => {
        current = false
        clearTimeout(timer)
      })
      if (!timer) void run()
    },
    { flush: 'sync' },
  )
  return { results, loading, error, highlighted }
}
