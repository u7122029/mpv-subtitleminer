// Creates the "Subminer Word" and "Subminer Sentence" note types in Anki via
// AnkiConnect. If a note type already exists, its card templates and styling are
// updated and any fields missing from it are added (existing fields and notes
// are never removed or changed).
//
// Usage (Anki must be running with AnkiConnect):  node anki/install-note-types.mjs

import { readFile } from 'node:fs/promises'

const ANKI_CONNECT_URL = 'http://127.0.0.1:8765'
const dir = new URL('.', import.meta.url)
const read = (name) => readFile(new URL(name, dir), 'utf8')

const NOTE_TYPES = [
  {
    name: 'Subminer Word',
    // Expression must stay first: Yomitan checks duplicates on the first field.
    fields: [
      'Expression',
      'Reading',
      'Furigana',
      'PitchAccent',
      'WordAudio',
      'Glossary',
      'Sentence',
      'SentenceTranslation',
      'SentenceAudio',
      'Picture',
      // Further examples (sentence + translation + audio + screenshot per block),
      // appended by the app when a card that already has an example is mined again.
      'MoreExamples',
      'Notes',
    ],
    cardName: 'Recognition',
    front: 'word-front.html',
    back: 'word-back.html',
  },
  {
    name: 'Subminer Sentence',
    // Sentence must stay first: Anki rejects notes whose first field is empty.
    fields: ['Sentence', 'Translation', 'Audio', 'Picture', 'Source', 'Notes'],
    cardName: 'Sentence',
    front: 'sentence-front.html',
    back: 'sentence-back.html',
  },
]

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

const css = await read('style.css')
const existing = await invoke('modelNames')

for (const nt of NOTE_TYPES) {
  const template = { Front: await read(nt.front), Back: await read(nt.back) }

  if (existing.includes(nt.name)) {
    // Add fields introduced since the note type was created, before the templates
    // that reference them (Anki rejects templates naming unknown fields).
    const have = await invoke('modelFieldNames', { modelName: nt.name })
    for (const [index, field] of nt.fields.entries()) {
      if (have.includes(field)) continue
      await invoke('modelFieldAdd', {
        modelName: nt.name,
        fieldName: field,
        index: Math.min(index, have.length),
      })
      have.splice(Math.min(index, have.length), 0, field)
      console.log(`Added field "${field}" to "${nt.name}"`)
    }

    const [cardName] = Object.keys(await invoke('modelTemplates', { modelName: nt.name }))
    await invoke('updateModelTemplates', {
      model: { name: nt.name, templates: { [cardName ?? nt.cardName]: template } },
    })
    await invoke('updateModelStyling', { model: { name: nt.name, css } })
    console.log(`Updated templates and styling of "${nt.name}"`)
  } else {
    await invoke('createModel', {
      modelName: nt.name,
      inOrderFields: nt.fields,
      css,
      isCloze: false,
      cardTemplates: [{ Name: nt.cardName, ...template }],
    })
    console.log(`Created "${nt.name}"`)
  }
}
