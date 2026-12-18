// Types for note-types-core.mjs, so the web page (TypeScript) can import it.

export interface NoteTypeDefinition {
  name: string;
  fields: string[];
  cardName: string;
  /** Fields whose [sound:…] tags are turned into <audio> players (see soundToPlayer). */
  playerAudioFields?: string[];
  front: string;
  back: string;
}

export interface NoteTypeDefinitions {
  /** Card style version, stamped into the templates in place of %STYLE_VERSION%. */
  styleVersion: number;
  css: string;
  noteTypes: NoteTypeDefinition[];
}

export type InstalledStyle =
  number | null | "partial" | "ambiguous" | "unknown";
type Templates = Record<string, { Front: string; Back: string }>;
export function templateName(
  templates: Templates,
  configured: string,
): string | null;
export function installedStyle(
  templates: Templates,
  configured: string,
  css: string,
): InstalledStyle;

export function installNoteTypes(deps: {
  choose: (message: string) => string | null | Promise<string | null>;
  confirm: (message: string) => boolean | Promise<boolean>;
  invoke: (action: string, params?: object) => Promise<unknown>;
  read: (name: string) => Promise<string> | string;
  definitions: NoteTypeDefinitions;
  log?: (message: string) => void;
}): Promise<string[]>;

/** The card style version stamped into an installed template, or null if it has none. */
export function styleVersionIn(html: string | null | undefined): number | null;

/** `[sound:x]` tags → `<audio>` players for `x`, which Anki doesn't autoplay. */
export function soundToPlayer(html: string): string;
