// Creates the "Subminer Word" and "Subminer Sentence" note types in Anki via
// AnkiConnect. If a note type already exists, its card templates and styling are
// updated and any fields missing from it are added (existing fields and notes
// are never removed; see note-types-core.mjs for the one change made to notes).
//
// Usage (Anki must be running with AnkiConnect):  node anki/install-note-types.mjs
// The web page can do the same from Settings → Connection (Setup checklist).

import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { readFile } from 'node:fs/promises'
import { installNoteTypes } from './note-types-core.mjs'

const ANKI_CONNECT_URL = 'http://127.0.0.1:8765'
const dir = new URL('.', import.meta.url)
const read = (name) => readFile(new URL(name, dir), 'utf8')

async function invoke(action, params = {}) {
  const res = await fetch(ANKI_CONNECT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, version: 6, params }),
  })
  const data = await res.json()
  if (data.error) throw new Error(`${action}: ${data.error}`)
  return data.result
}

const definitions = JSON.parse(await read('note-types.json'))
const prompts = createInterface({input:stdin,output:stdout})
try {
  const changes = await installNoteTypes({
    invoke, read, definitions, log: console.log,
    choose: message => prompts.question(message+'\n> '),
    confirm: async message => /^y(es)?$/i.test((await prompts.question(message+'\nProceed? [y/N] ')).trim()),
  })
  if (!changes.length) console.log('Cancelled. No changes made.')
} finally {
  prompts.close()
}
