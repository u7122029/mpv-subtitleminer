import { ref, shallowRef, type Ref } from 'vue'
import type * as Anki from '../services/ankiConnect'
import type { ToastApi } from './useToast'

type Fields = Record<string, string>
type Change = {
  id: number
  noteId: number
  modelName: string
  label: string
  before: Fields
  after: Fields
}
type Line = { id: number; sub_end: number }
/** A field change recorded for undo. */
type Recorded = { id: number; noteId: number }
type Selection<T> = {
  primaryMsgs: T[]
  secondaryMsgs: T[]
  first: T | undefined
  last: T | undefined
  mediaId: number
}

type MiningFlow<T> = {
  sendingToAnki: Ref<boolean>
  recent: Ref<Change[]>
  writeFields: (note: Anki.NoteInfo, fields: Fields, label: string) => Promise<Change | undefined>
  undo: (id: number) => Promise<void>
  runCardFlow: (
    errorFallback: string,
    successMessage: (count: number) => string,
    run: (selection: Selection<T>) => Promise<string | number | Recorded | null | undefined>,
    shortcut?: [T[], T[]],
  ) => Promise<string>
}

export function useMining<T extends Line>(
  anki: Pick<typeof Anki, 'getNote' | 'updateNoteFields'>,
  toast: ToastApi,
  ui: {
    busy: () => boolean
    selection: () => [T[], T[]]
    generation: () => number
    clear: () => void
    browse: (id: number) => void
    restored: (id: number) => void
    changed?: (note: Anki.NoteInfo) => void
  },
): MiningFlow<T> {
  const sendingToAnki = ref(false)
  const recent = shallowRef<Change[]>([])
  let nextId = 0

  function changed(note: Anki.NoteInfo, updates: Fields) {
    const fields = { ...note.fields }
    for (const [field, value] of Object.entries(updates))
      fields[field] = { ...note.fields[field]!, value }
    ui.changed?.({ ...note, fields })
  }

  async function writeFields(note: Anki.NoteInfo, fields: Fields, label: string) {
    const keys = Object.keys(fields).filter((key) => note.fields[key]?.value !== fields[key])
    if (keys.some((key) => !note.fields[key]))
      throw new Error('Check the field mapping in Settings.')
    if (!keys.length) return
    const change: Change = {
      id: ++nextId,
      noteId: note.noteId,
      modelName: note.modelName,
      label,
      before: Object.fromEntries(keys.map((k) => [k, note.fields[k]!.value])),
      after: Object.fromEntries(keys.map((k) => [k, fields[k]!])),
    }
    await anki.updateNoteFields(note.noteId, change.after)
    recent.value = [change, ...recent.value].slice(0, 10)
    changed(note, change.after)
    return change
  }

  async function undo(id: number) {
    const change = recent.value.find((entry) => entry.id === id)
    if (!change || sendingToAnki.value || ui.busy()) return
    sendingToAnki.value = true
    try {
      const note = await anki.getNote(change.noteId)
      if (
        !note ||
        note.modelName !== change.modelName ||
        Object.entries(change.after).some(([k, v]) => note.fields[k]?.value !== v)
      ) {
        throw new Error('Cannot undo. The note or its fields changed in Anki.')
      }
      await anki.updateNoteFields(change.noteId, change.before)
      recent.value = recent.value.filter((entry) => entry.id !== id)
      changed(note, change.before)
      ui.restored(change.noteId)
      toast.success('Restored previous example fields')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not undo this change')
    } finally {
      sendingToAnki.value = false
    }
  }

  const runCardFlow: MiningFlow<T>['runCardFlow'] = async (
    errorFallback,
    successMessage,
    run,
    shortcut,
  ) => {
    if (sendingToAnki.value || ui.busy()) return 'Anki is busy'
    const generation = ui.generation()
    const [primaryMsgs, secondaryMsgs] = shortcut ?? ui.selection()
    const first = primaryMsgs[0]
    const anchor = first ?? secondaryMsgs[0]
    if (!anchor) return 'No subtitle selected'
    const last = first ? primaryMsgs.reduce((a, b) => (a.sub_end > b.sub_end ? a : b)) : undefined
    sendingToAnki.value = true
    try {
      const result = await run({ primaryMsgs, secondaryMsgs, first, last, mediaId: anchor.id })
      if (result == null) return 'No field changes'
      if (!shortcut && generation === ui.generation()) ui.clear()
      if (typeof result === 'string') return result
      const noteId = typeof result === 'number' ? result : result.noteId
      const message = successMessage(primaryMsgs.length + secondaryMsgs.length)
      toast.success(message, {
        action: { label: 'Browse', onClick: () => ui.browse(noteId) },
        undoId: typeof result === 'number' ? undefined : result.id,
      })
      return message
    } catch (err) {
      const message = err instanceof Error ? err.message : errorFallback
      toast.error(message)
      return message
    } finally {
      sendingToAnki.value = false
    }
  }
  return { recent, writeFields, undo, runCardFlow, sendingToAnki }
}
