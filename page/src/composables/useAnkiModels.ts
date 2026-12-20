// The AnkiConnect connection as the settings need it: status, note types with their fields,
// decks, and the style versions of the bundled note types.
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import * as anki from '../services/ankiConnect'
import {
  type InstalledStyle,
  SUBMINER_NOTE_TYPES,
  getInstalledStyleVersions,
} from '../services/noteTypes'

export type AnkiConnectionStatus = 'untested' | 'testing' | 'connected' | 'error'

export interface AnkiModels {
  status: Ref<AnkiConnectionStatus>
  version: Ref<number | null>
  error: Ref<string | null>
  decks: Ref<string[]>
  loading: Ref<boolean>
  loadError: Ref<string | null>
  installedStyles: Ref<Record<string, InstalledStyle>>
  modelNames: ComputedRef<string[]>
  fieldsFor: (noteType: string) => string[]
  loadModels: () => Promise<void>
  /** Checks the connection, then loads note types and decks. */
  test: () => Promise<void>
}

export function useAnkiModels(afterLoad?: () => void): AnkiModels {
  const status = ref<AnkiConnectionStatus>('untested')
  const version = ref<number | null>(null)
  const error = ref<string | null>(null)
  const modelsWithFields = ref<Record<string, string[]>>({})
  const decks = ref<string[]>([])
  const loading = ref(false)
  const loadError = ref<string | null>(null)
  const installedStyles = ref<Record<string, InstalledStyle>>({})

  const modelNames = computed(() => Object.keys(modelsWithFields.value).sort())
  const fieldsFor = (noteType: string): string[] =>
    noteType ? (modelsWithFields.value[noteType] ?? []) : []

  async function loadModels() {
    if (loading.value) return
    loading.value = true
    loadError.value = null
    try {
      const [models, deckList] = await Promise.all([anki.getModelsWithFields(), anki.deckNames()])
      modelsWithFields.value = models
      decks.value = [...deckList].sort()
      const names = SUBMINER_NOTE_TYPES.filter((name) => name in models)
      installedStyles.value = await getInstalledStyleVersions(names)
      afterLoad?.()
    } catch (err) {
      loadError.value = err instanceof Error ? err.message : 'Failed to load models'
    } finally {
      loading.value = false
    }
  }

  async function test() {
    status.value = 'testing'
    error.value = null
    try {
      version.value = await anki.getVersion()
      status.value = 'connected'
      await loadModels()
    } catch (err) {
      status.value = 'error'
      error.value = err instanceof Error ? err.message : 'Unknown error'
    }
  }

  return {
    status,
    version,
    error,
    decks,
    loading,
    loadError,
    installedStyles,
    modelNames,
    fieldsFor,
    loadModels,
    test,
  }
}
