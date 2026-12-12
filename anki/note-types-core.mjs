// Creates or updates the Subminer note types through AnkiConnect. Shared by the command-line
// installer (install-note-types.mjs) and the web page's "Install note types" button, which
// pass in how to call AnkiConnect and how to read the template files.
//
// The note types are defined in note-types.json. Field order matters there:
// - "Subminer Word": Expression must stay first, because Yomitan checks duplicates on the
//   first field.
// - "Subminer Sentence": Sentence must stay first, because Anki rejects notes whose first
//   field is empty.
// - MoreExamples holds further examples (sentence, translation, audio and screenshot per
//   block). The app appends them when a card that already has an example is mined again.
//
// If a note type already exists, its card templates and styling are updated and any fields
// missing from it are added. Existing fields and notes are never removed or changed.

/**
 * @param {object} deps
 * @param {(action: string, params?: object) => Promise<any>} deps.invoke  AnkiConnect call
 * @param {(name: string) => Promise<string> | string} deps.read  reads a file in anki/
 * @param {{ css: string, noteTypes: Array<{ name: string, fields: string[], cardName: string, front: string, back: string }> }} deps.definitions  note-types.json
 * @param {(message: string) => void} [deps.log]
 * @returns {Promise<string[]>} what was done, one line per change
 */
export async function installNoteTypes({ invoke, read, definitions, log = () => {} }) {
  const done = []
  const report = (message) => {
    done.push(message)
    log(message)
  }

  const css = await read(definitions.css)
  const existing = await invoke('modelNames')

  for (const nt of definitions.noteTypes) {
    const template = { Front: await read(nt.front), Back: await read(nt.back) }

    if (existing.includes(nt.name)) {
      // Add fields introduced since the note type was created, before the templates that
      // reference them (Anki rejects templates naming unknown fields).
      const have = await invoke('modelFieldNames', { modelName: nt.name })
      for (const [index, field] of nt.fields.entries()) {
        if (have.includes(field)) continue
        const at = Math.min(index, have.length)
        await invoke('modelFieldAdd', {
          modelName: nt.name,
          fieldName: field,
          index: at,
        })
        have.splice(at, 0, field)
        report(`Added field "${field}" to "${nt.name}"`)
      }

      const [cardName] = Object.keys(await invoke('modelTemplates', { modelName: nt.name }))
      await invoke('updateModelTemplates', {
        model: {
          name: nt.name,
          templates: { [cardName ?? nt.cardName]: template },
        },
      })
      await invoke('updateModelStyling', { model: { name: nt.name, css } })
      report(`Updated templates and styling of "${nt.name}"`)
    } else {
      await invoke('createModel', {
        modelName: nt.name,
        inOrderFields: nt.fields,
        css,
        isCloze: false,
        cardTemplates: [{ Name: nt.cardName, ...template }],
      })
      report(`Created "${nt.name}"`)
    }
  }

  return done
}
