// An in-memory NoteStore (see src/services/mining.ts) for commit tests.
import { AnkiUnavailable } from '../../src/services/ankiConnect.ts'

export function memoryNoteStore(notes = []) {
  const byId = new Map(notes.map((note) => [note.noteId, structuredClone(note)]))
  const log = []
  let nextChange = 0
  let nextNote = 1000
  const store = {
    log,
    notes: byId,
    /** Set to an action name to make it fail as if Anki became unreachable. */
    unreachable: null,
    /** Set to an action name to lose the reply after the action took effect. */
    loseReply: null,
    async ping() {
      fail('ping')
    },
    async getNote(noteId) {
      fail('getNote')
      const note = byId.get(noteId)
      return note ? structuredClone(note) : null
    },
    async getLastNote(noteType) {
      fail('getLastNote')
      const matches = [...byId.values()].filter((n) => n.modelName === noteType)
      return matches.length ? structuredClone(matches.at(-1)) : null
    },
    async storeMedia(filename) {
      fail('storeMedia')
      log.push(['storeMedia', filename])
      return filename
    },
    async addNote(deck, noteType, fields, tags) {
      fail('addNote')
      const noteId = ++nextNote
      byId.set(noteId, {
        noteId,
        modelName: noteType,
        tags,
        fields: Object.fromEntries(
          Object.entries(fields).map(([k, value], order) => [k, { value, order }]),
        ),
      })
      log.push(['addNote', deck, noteType, fields, tags])
      lost('addNote')
      return noteId
    },
    async writeFields(note, fields, label) {
      fail('writeFields')
      const stored = byId.get(note.noteId)
      for (const [key, value] of Object.entries(fields)) stored.fields[key].value = value
      log.push(['writeFields', note.noteId, fields, label])
      lost('writeFields')
      return { id: ++nextChange, noteId: note.noteId }
    },
    async addTags(noteIds, tags) {
      fail('addTags')
      log.push(['addTags', noteIds, tags])
    },
    writes: () => log.filter(([action]) => action === 'addNote' || action === 'writeFields'),
  }
  function fail(action) {
    if (store.unreachable === action) throw new AnkiUnavailable('Anki is not running')
  }
  function lost(action) {
    if (store.loseReply === action) throw new AnkiUnavailable('reply lost')
  }
  return store
}

export function wordNote(noteId, fields, modelName = 'Word') {
  return {
    noteId,
    modelName,
    tags: [],
    fields: Object.fromEntries(
      Object.entries(fields).map(([k, value], order) => [k, { value, order }]),
    ),
  }
}
