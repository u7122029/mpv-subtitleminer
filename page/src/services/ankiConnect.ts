/**
 * AnkiConnect API Service
 * Handles all communication with AnkiConnect on port 8765
 */

import type { JsonObject, JsonValue } from '../types/json'

const ANKI_CONNECT_URL = 'http://127.0.0.1:8765'
const API_VERSION = 6

interface AnkiRequest {
  action: string
  version: number
  params?: JsonValue
}

interface AnkiResponse<T = JsonValue> {
  result: T
  error: string | null
}

interface AnkiActionRequest extends JsonObject {
  action: string
  version: number
  params: Record<string, JsonValue>
}

interface AnkiActionResponse<T = JsonValue> {
  result: T
  error: string | null
}

export interface NoteInfo {
  noteId: number
  modelName: string
  tags: string[]
  fields: Record<string, { value: string; order: number }>
}

export class AnkiUnavailable extends Error {}
class AnkiConnectError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AnkiConnectError'
  }
}

export async function invoke<T>(
  action: string,
  params?: JsonValue,
  signal?: AbortSignal,
): Promise<T> {
  const request: AnkiRequest = { action, version: API_VERSION }
  if (params) {
    request.params = params
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30000)
  try {
    const response = await fetch(ANKI_CONNECT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    })
    if (!response.ok)
      throw new AnkiConnectError(`[${action}] HTTP ${response.status}: ${response.statusText}`)
    const data = (await response.json()) as AnkiResponse<T>
    if (data.error) throw new AnkiConnectError(`[${action}] ${data.error}`)
    return data.result
  } catch (err) {
    if (controller.signal.aborted)
      throw new AnkiUnavailable(
        `[${action}] Anki timed out. Changes may have completed. Check Anki before retrying.`,
      )
    if (err instanceof AnkiConnectError) throw err
    if (err instanceof TypeError) throw new AnkiUnavailable(`[${action}] Cannot reach AnkiConnect.`)
    throw new AnkiConnectError(`[${action}] ${String(err)}`)
  } finally {
    clearTimeout(timer)
  }
}

async function multiInvoke<T>(actions: AnkiActionRequest[]): Promise<AnkiActionResponse<T>[]> {
  return invoke<AnkiActionResponse<T>[]>('multi', { actions })
}

/**
 * Test connection and get AnkiConnect version
 */
export async function getVersion(): Promise<number> {
  return invoke<number>('version')
}

/**
 * Get list of all note type (model) names
 */
async function getModelNames(): Promise<string[]> {
  return invoke<string[]>('modelNames')
}

/**
 * Get all models with their fields in a single batch request
 */
export async function getModelsWithFields(): Promise<Record<string, string[]>> {
  const modelNames = await getModelNames()

  const actions: AnkiActionRequest[] = modelNames.map((modelName) => ({
    action: 'modelFieldNames',
    version: API_VERSION,
    params: { modelName },
  }))

  const results = await multiInvoke<string[]>(actions)

  const modelsWithFields: Record<string, string[]> = {}
  modelNames.forEach((name, index) => {
    const item = results[index]
    if (!item) {
      modelsWithFields[name] = []
      return
    }
    if (item.error) {
      console.warn(`AnkiConnect multi: modelFieldNames failed for "${name}": ${item.error}`)
      modelsWithFields[name] = []
      return
    }
    modelsWithFields[name] = item.result ?? []
  })

  return modelsWithFields
}

/**
 * Get a note type's card templates, keyed by card name
 */
export async function getModelTemplates(
  modelName: string,
): Promise<Record<string, { Front: string; Back: string }>> {
  return invoke<Record<string, { Front: string; Back: string }>>('modelTemplates', { modelName })
}

/**
 * Get a note type's shared card CSS
 */
export async function getModelStyling(modelName: string): Promise<{ css: string }> {
  return invoke<{ css: string }>('modelStyling', { modelName })
}

/**
 * Get the list of all deck names
 */
export async function deckNames(): Promise<string[]> {
  return invoke<string[]>('deckNames')
}

/** Create a deck, or do nothing if it exists. */
export async function createDeck(deck: string): Promise<number> {
  return invoke<number>('createDeck', { deck })
}

/**
 * Create a new note. Rejects duplicates (no allowDuplicate) so Anki's own
 * duplicate detection applies.
 * @param duplicateDeck Only look for duplicates in this deck and its subdecks
 * @returns The new note ID
 */
export async function addNote(
  deckName: string,
  modelName: string,
  fields: Record<string, string>,
  tags: string[],
  duplicateDeck?: string,
): Promise<number> {
  const options: JsonObject = duplicateDeck
    ? {
        options: {
          allowDuplicate: false,
          duplicateScope: 'deck',
          duplicateScopeOptions: { deckName: duplicateDeck, checkChildren: true },
        },
      }
    : {}
  return invoke<number>('addNote', {
    note: { deckName, modelName, fields, tags, ...options },
  })
}

/**
 * Find notes matching a query
 * @param query Anki search query (e.g., "deck:Default added:1")
 */
async function findNotes(query: string, signal?: AbortSignal): Promise<number[]> {
  return invoke<number[]>('findNotes', { query }, signal)
}

/**
 * Get detailed info about notes
 */
async function getNotesInfo(notes: number[], signal?: AbortSignal): Promise<NoteInfo[]> {
  return invoke<NoteInfo[]>('notesInfo', { notes }, signal)
}

/**
 * Store a media file in Anki's collection
 * @param filename The filename to store as
 * @param media The encoded image or audio clip
 */
export async function storeMediaFile(filename: string, media: Blob): Promise<string> {
  // AnkiConnect is the only consumer that requires base64.
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(reader.error?.message ?? 'Could not read media'))
    reader.onload = () => {
      const url = reader.result
      if (typeof url !== 'string') return reject(new Error('Expected a media data URL'))
      resolve(url.slice(url.indexOf(',') + 1))
    }
    reader.readAsDataURL(media)
  })
  return invoke<string>('storeMediaFile', { filename, data })
}

/**
 * Read a file from Anki's media folder.
 * @returns The file's contents as base64, or false if it doesn't exist
 */
export async function retrieveMediaFile(filename: string): Promise<string | false> {
  return invoke<string | false>('retrieveMediaFile', { filename })
}

/**
 * Update fields of an existing note
 */
export async function updateNoteFields(
  noteId: number,
  fields: Record<string, string>,
): Promise<null> {
  return invoke<null>('updateNoteFields', {
    note: { id: noteId, fields },
  })
}

/**
 * Add one or more tags to existing notes
 * @param noteIds Note IDs to tag
 * @param tags Space-separated tag string
 */
export async function addTags(noteIds: number[], tags: string): Promise<null> {
  return invoke<null>('addTags', { notes: noteIds, tags })
}

/**
 * Get the most recently added notes
 * @param count Number of recent notes to fetch
 * @param modelName Optional filter by note type
 */
async function getRecentNotes(
  count: number = 10,
  modelName?: string,
  deck?: string,
  signal?: AbortSignal,
): Promise<NoteInfo[]> {
  const scope = scopeQuery(modelName, deck)
  const noteIds = await findNotes(`${scope} added:1`.trim(), signal)
  if (noteIds.length === 0) {
    // Try last 7 days
    const weekNoteIds = await findNotes(`${scope} added:7`.trim(), signal)
    if (weekNoteIds.length === 0) return []
    const recentIds = [...weekNoteIds].sort((a, b) => a - b).slice(-count)
    return getNotesInfo(recentIds, signal)
  }

  const recentIds = [...noteIds].sort((a, b) => a - b).slice(-count)
  return getNotesInfo(recentIds, signal)
}

/**
 * Find the last added note of a specific type
 */
export async function getLastNote(
  modelName?: string,
  deck?: string,
  signal?: AbortSignal,
): Promise<NoteInfo | null> {
  const notes = await getRecentNotes(1, modelName, deck, signal)
  return notes[0] ?? null
}

/**
 * Get a single note by id, or null if it no longer exists
 */
export async function getNote(noteId: number, signal?: AbortSignal): Promise<NoteInfo | null> {
  const [info] = await getNotesInfo([noteId], signal)
  // notesInfo returns an empty object for ids that don't exist.
  return info && info.noteId ? info : null
}

/** Escape characters Anki search treats specially (quotes, wildcards, field separator). */
function escapeSearch(value: string): string {
  return value.replace(/[\\"*_:]/g, (c) => `\\${c}`)
}

/** Search restricted to a note type and (optionally) a deck, including subdecks. */
function scopeQuery(modelName?: string, deck?: string): string {
  const parts: string[] = []
  if (modelName) parts.push(`"note:${escapeSearch(modelName)}"`)
  if (deck) parts.push(`"deck:${escapeSearch(deck)}"`)
  return parts.join(' ')
}

const plainValue = (html: string) =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|\s+/g, ' ')
    .trim()
    .toLowerCase()

/** Which of `values` are the whole content of `field` on some note (in `deck`, if given). */
export async function existingValues(
  modelName: string,
  deck: string,
  field: string,
  values: readonly string[],
  signal?: AbortSignal,
): Promise<Set<string>> {
  const existing = new Set<string>()
  const html = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  for (let i = 0; i < values.length; i += 40) {
    const batch = values.slice(i, i + 40)
    const terms = batch.map((value) => `"${escapeSearch(field)}:${escapeSearch(html(value))}"`)
    const ids = await findNotes(`${scopeQuery(modelName, deck)} (${terms.join(' or ')})`, signal)
    const found = new Set<string>()
    for (let j = 0; j < ids.length; j += 50)
      for (const note of await getNotesInfo(ids.slice(j, j + 50), signal))
        found.add(plainValue(note.fields?.[field]?.value ?? ''))
    for (const value of batch) if (found.has(plainValue(html(value)))) existing.add(value)
  }
  return existing
}

/** Fetch candidates in batches, then let the caller verify exact field text. */
export async function* sentenceCandidates(
  model: string,
  deck: string,
  fields: string[],
  lines: string[],
  signal?: AbortSignal,
): AsyncGenerator<NoteInfo[]> {
  // Plain Anki searches miss sentences interrupted by <b> and other inline markup.
  // Encode the literal characters as regex code points, never as query syntax.
  const pattern = lines
    .map((line) => {
      const chars = Array.from(line).slice(0, 100)
      const body = chars
        .map((char) => {
          if (char === ' ') return '(?:\\s|&nbsp;)+'
          const literal = '\\x{' + char.codePointAt(0)!.toString(16) + '}'
          const entity = char === '<' ? '&lt;' : char === '>' ? '&gt;' : char === '&' ? '&amp;' : ''
          return entity ? '(?:' + literal + '|' + entity + ')' : literal
        })
        .join('(?:<[^>]+>)*')
      return body + (chars.join('') === line ? '\\s*(?:<|$)' : '')
    })
    .join('|')
  const terms = fields
    .filter(Boolean)
    .map((field) => '"' + escapeSearch(field) + ':re:(?:^|>)\\s*(?:' + pattern + ')"')
    .join(' or ')
  const ids = await findNotes(scopeQuery(model, deck) + ' (' + terms + ')', signal)
  for (let i = 0; i < ids.length; i += 50) yield await getNotesInfo(ids.slice(i, i + 50), signal)
}

/**
 * Search notes of a note type (optionally within a deck), newest first. `text` is
 * matched as a substring of any field; empty `text` lists the newest notes.
 */
export async function searchNotes(
  modelName: string,
  deck: string,
  text: string,
  limit = 50,
): Promise<NoteInfo[]> {
  const terms = text.trim() ? [`"${escapeSearch(text.trim())}"`] : []
  const query = [scopeQuery(modelName, deck), ...terms].join(' ').trim()
  const noteIds = await findNotes(query)
  const newest = [...noteIds].sort((a, b) => b - a).slice(0, limit)
  if (newest.length === 0) return []
  const infos = await getNotesInfo(newest)
  return infos.sort((a, b) => b.noteId - a.noteId)
}

/**
 * Find the newest note of a note type, however old it is
 */
export async function getNewestNoteOfType(modelName: string): Promise<NoteInfo | null> {
  const noteIds = await findNotes(scopeQuery(modelName))
  if (noteIds.length === 0) return null
  const newest = Math.max(...noteIds)
  const [info] = await getNotesInfo([newest])
  return info ?? null
}

/**
 * GUI operations
 */
export async function guiBrowse(query: string): Promise<number[]> {
  return invoke<number[]>('guiBrowse', { query })
}

/**
 * Opens Anki's card browser on one note and selects its card, so the editor beside the list
 * shows the note's fields. Brings the browser to the front.
 */
export async function openNoteInBrowser(noteId: number): Promise<void> {
  const cards = await guiBrowse(`nid:${noteId}`)
  const card = cards[0]
  if (card === undefined) return
  try {
    await invoke<boolean>('guiSelectCard', { card })
  } catch {
    // AnkiConnect versions before guiSelectCard only have the older name.
    await invoke<boolean>('guiSelectNote', { note: card })
  }
}
