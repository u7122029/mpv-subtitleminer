// Installs the bundled "Subminer Word" / "Subminer Sentence" note types from the page, using
// the same definitions and logic as anki/install-note-types.mjs (see anki/note-types-core.mjs).
import { installNoteTypes as install, styleVersionIn } from '../../../anki/note-types-core.mjs'
import definitions from '../../../anki/note-types.json'
import css from '../../../anki/style.css?raw'
import wordFront from '../../../anki/word-front.html?raw'
import wordBack from '../../../anki/word-back.html?raw'
import sentenceFront from '../../../anki/sentence-front.html?raw'
import sentenceBack from '../../../anki/sentence-back.html?raw'
import { getModelTemplates, invoke } from './ankiConnect'
import { REPO } from './updates'
import type { JsonValue } from '../types/json'

const files: Record<string, string> = {
  'style.css': css,
  'word-front.html': wordFront,
  'word-back.html': wordBack,
  'sentence-front.html': sentenceFront,
  'sentence-back.html': sentenceBack,
}

/** Where each bundled note type's fields and Yomitan setup are documented. */
const DOCS = `https://github.com/${REPO}/blob/master/anki/README.md`
export const NOTE_TYPE_DOCS: Record<string, string> = {
  'Subminer Word': `${DOCS}#subminer-word-word-mining`,
  'Subminer Sentence': `${DOCS}#subminer-sentence-sentence-mining`,
}

/** Names of the bundled note types. */
export const SUBMINER_NOTE_TYPES: string[] = definitions.noteTypes.map((nt) => nt.name)

/** Card style version of the bundled templates (anki/note-types.json "styleVersion"). */
export const STYLE_VERSION: number = definitions.styleVersion

/**
 * The card style version installed in Anki for each of `names` that exists there: a number,
 * or null for templates from before card styles were versioned.
 */
export async function getInstalledStyleVersions(
  names: string[],
): Promise<Record<string, number | null>> {
  const entries = await Promise.all(
    names.map(async (name) => {
      const templates = await getModelTemplates(name)
      const [first] = Object.values(templates)
      return [name, styleVersionIn(first?.Back)] as const
    }),
  )
  return Object.fromEntries(entries)
}

/** Creates the note types, or updates their templates/styling and adds missing fields. */
export function installSubminerNoteTypes(): Promise<string[]> {
  return install({
    invoke: (action, params) => invoke(action, params as JsonValue | undefined),
    read: (name) => {
      const content = files[name]
      if (content === undefined) throw new Error(`Missing bundled note type file: ${name}`)
      return content
    },
    definitions,
  })
}
