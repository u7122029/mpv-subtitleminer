import { ref, onMounted, onBeforeUnmount, type Ref } from 'vue'
import { AnkiUnavailable, getVersion, type NoteInfo } from '../services/ankiConnect'
import type { WordCardSettings, SentenceCardSettings } from '../types/settings'
import type { ToastApi } from './useToast'
import { stampDraft, upgradeDraft, type StoredDraft } from '../services/drafts.ts'

export type Upload = { field: string; filename: string; data: Blob; kind: 'audio' | 'image' }
type Word = {
  kind: 'word'
  config: WordCardSettings
  shown: NoteInfo | null
  noteId?: number
  mode: 'append' | 'overwrite' | 'fill'
  index: number | null
  translation: string
  label: string
}
type Sentence = { kind: 'sentence'; config: SentenceCardSettings; fields: Record<string, string> }
export type Draft = (Word | Sentence) & { text: string; files: Upload[] }
type Summary = { id: string; label: string; reason: string; created: number }
type Replay = (draft: Draft, manual: boolean, beforeWrite: () => Promise<void>) => Promise<void>
type Queue = {
  pending: Ref<Summary[]>
  syncing: Ref<boolean>
  save: (draft: Draft, uncertain: boolean) => Promise<string>
  retry: (id?: string) => Promise<void>
  discard: (id: string) => Promise<void>
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('subminer-offline', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('pending', { keyPath: 'id' })
      request.result.createObjectStore('drafts')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? Error('Could not open offline storage'))
  })
}

// Keep summaries separate so polling never reads media into memory.
async function transaction<T>(
  mode: IDBTransactionMode,
  operation: (meta: IDBObjectStore, items: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(['pending', 'drafts'], mode)
      tx.onabort = () => reject(tx.error ?? Error('Could not save offline changes'))
      try {
        const result = operation(tx.objectStore('pending'), tx.objectStore('drafts'))
        tx.oncomplete = () => resolve(result.result)
      } catch (err) {
        tx.abort()
        reject(err instanceof Error ? err : Error(String(err)))
      }
    })
  } finally {
    db.close()
  }
}
const list = async (): Promise<Summary[]> =>
  transaction<Summary[]>('readonly', (meta) => meta.getAll() as IDBRequest<Summary[]>)
const remove = (id: string) =>
  transaction('readwrite', (meta, items) => {
    items.delete(id)
    return meta.delete(id)
  })
const uncertainMessage = 'Check Anki first. This write may already have completed.'
export function useOfflineQueue(toast: ToastApi, busy: () => boolean, replay: Replay): Queue {
  const pending = ref<Summary[]>([])
  const syncing = ref(false)
  let interval: number | undefined
  const channel =
    typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('subminer-queue')
  async function refresh() {
    pending.value = (await list()).sort((a, b) => a.created - b.created)
  }
  async function save(draft: Draft, uncertain: boolean) {
    const id = crypto.randomUUID()
    const summary: Summary = {
      id,
      created: Date.now(),
      label:
        (draft.kind === 'word' ? draft.label || 'Word card' : 'Sentence card') +
        ' · ' +
        (draft.text || 'Media').slice(0, 80),
      reason: uncertain
        ? uncertainMessage
        : draft.kind === 'word' && !draft.shown
          ? 'Confirm the target when Anki is available.'
          : '',
    }
    // A Vue proxy cannot be structured-cloned. Keep the Blobs outside the JSON copy.
    const data = stampDraft({
      ...(JSON.parse(JSON.stringify({ ...draft, files: [] })) as Draft),
      files: draft.files,
    })
    await transaction('readwrite', (meta, items) => {
      items.add(data, id)
      return meta.add(summary)
    })
    pending.value.push(summary)
    channel?.postMessage(id)
    const message = summary.reason || 'Saved offline. Will retry when Anki is available.'
    toast.warning(message)
    return message
  }
  async function retry(id?: string) {
    if (syncing.value || busy() || (!id && document.hidden)) return
    syncing.value = true
    try {
      // Re-read under the origin-wide lock so two tabs cannot replay the same item.
      await navigator.locks.request('subminer-replay', async () => {
        await refresh()
        const entry = pending.value.find((item) => (id ? item.id === id : !item.reason))
        if (!entry) return
        let started = false
        const mark = async (reason: string) => {
          await transaction('readwrite', (meta) => meta.put({ ...entry, reason }))
          entry.reason = reason
        }
        try {
          await getVersion()
          const draft = upgradeDraft(
            await transaction<StoredDraft>(
              'readonly',
              (_, items) => items.get(entry.id) as IDBRequest<StoredDraft>,
            ),
          )
          await replay(draft, !!id, async () => {
            // A crash after this point must not trigger another automatic addNote.
            await mark(uncertainMessage)
            started = true
          })
          await remove(entry.id)
        } catch (error) {
          if (!started && !(error instanceof AnkiUnavailable))
            await mark(error instanceof Error ? error.message : 'Review this item')
          if (id || started) toast.warning(started ? uncertainMessage : String(error))
        } finally {
          channel?.postMessage(entry.id)
          await refresh()
        }
      })
    } catch (error) {
      toast.error(String(error))
    } finally {
      syncing.value = false
    }
  }
  async function discard(id: string) {
    if (!confirm('Discard this queued change and its saved media?')) return
    try {
      await navigator.locks.request('subminer-replay', () => remove(id))
      channel?.postMessage(id)
      await refresh()
    } catch (error) {
      toast.error(String(error))
    }
  }
  const resume = () => {
    if (pending.value.some((item) => !item.reason)) void retry()
  }
  onMounted(async () => {
    try {
      await refresh()
    } catch (error) {
      // A newer release upgraded the database. Its queued changes stay where they are.
      toast.warning(
        error instanceof DOMException && error.name === 'VersionError'
          ? 'The offline queue was saved by a newer version of mpv-subtitleminer. Update to see it.'
          : 'Offline queue unavailable in this browser.',
      )
      return
    }
    if (channel) channel.onmessage = () => void refresh()
    interval = window.setInterval(resume, 15000)
    document.addEventListener('visibilitychange', resume)
    resume()
  })
  onBeforeUnmount(() => {
    clearInterval(interval)
    channel?.close()
    document.removeEventListener('visibilitychange', resume)
  })
  return { pending, syncing, save, retry, discard }
}
