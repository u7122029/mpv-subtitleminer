// Types for note-types-core.mjs, so the web page (TypeScript) can import it.

export interface NoteTypeDefinition {
  name: string
  fields: string[]
  cardName: string
  front: string
  back: string
}

export interface NoteTypeDefinitions {
  css: string
  noteTypes: NoteTypeDefinition[]
}

export function installNoteTypes(deps: {
  invoke: (action: string, params?: object) => Promise<unknown>
  read: (name: string) => Promise<string> | string
  definitions: NoteTypeDefinitions
  log?: (message: string) => void
}): Promise<string[]>
