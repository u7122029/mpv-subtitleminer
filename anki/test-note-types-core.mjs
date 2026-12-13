// Tests note-types-core.mjs against a fake AnkiConnect (no Anki needed):
//   node anki/test-note-types-core.mjs

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { installNoteTypes } from './note-types-core.mjs'

const dir = new URL('.', import.meta.url)
const read = (name) => readFile(new URL(name, dir), 'utf8')
const definitions = JSON.parse(await read('note-types.json'))
const word = definitions.noteTypes.find((nt) => nt.name === 'Subminer Word')
const sentence = definitions.noteTypes.find((nt) => nt.name === 'Subminer Sentence')
assert.ok(word && sentence, 'note-types.json defines both note types')

// Fake Anki: "Subminer Word" exists but predates MoreExamples; "Subminer Sentence" doesn't.
const models = { 'Subminer Word': word.fields.filter((f) => f !== 'MoreExamples') }
const created = {}
const updated = []
const invoke = async (action, p = {}) => {
  switch (action) {
    case 'modelNames':
      return Object.keys(models)
    case 'modelFieldNames':
      return [...models[p.modelName]]
    case 'modelFieldAdd':
      models[p.modelName].splice(p.index, 0, p.fieldName)
      return null
    case 'modelTemplates':
      return { Recognition: {} }
    case 'updateModelTemplates':
    case 'updateModelStyling':
      updated.push(`${action}:${p.model.name}`)
      return null
    case 'createModel':
      models[p.modelName] = [...p.inOrderFields]
      created[p.modelName] = p
      return {}
  }
  throw new Error(`unexpected action ${action}`)
}

const done = await installNoteTypes({ invoke, read, definitions })

assert.deepEqual(models['Subminer Word'], word.fields, 'missing field added in the right place')
assert.deepEqual(updated, [
  'updateModelTemplates:Subminer Word',
  'updateModelStyling:Subminer Word',
])
const made = created['Subminer Sentence']
assert.ok(made, 'Subminer Sentence created')
assert.deepEqual(made.inOrderFields, sentence.fields)
assert.ok(made.css.includes('{'), 'styling read from style.css')
assert.ok(made.cardTemplates[0].Front.length > 0, 'front template read')
assert.ok(made.cardTemplates[0].Back.length > 0, 'back template read')
assert.equal(done.length, 3)

console.log(`ok: ${done.join('; ')}`)
