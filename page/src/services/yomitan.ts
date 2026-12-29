// The Yomitan API (https://github.com/yomidevs/yomitan-api): splits text into dictionary
// words and renders the same card fields the Yomitan popup would.
import { isJsonObject, type JsonObject, type JsonValue } from '../types/json.ts'

const YOMITAN_URL = 'http://127.0.0.1:19633'

export class YomitanUnavailable extends Error {}

export interface Headword {
  term: string
  reading: string
  /** Position in a frequency dictionary (1 is the most common word), if one is installed. */
  rank: number | null
}

/** A stretch of the text, with the dictionary form it was matched to. */
export interface Token {
  surface: string
  headword: Headword | null
}

export interface Definition {
  meaning: string
  /** A set phrase, idiom, proverb or grammar point rather than a plain word. */
  expression: boolean
}

export interface MediaFile {
  filename: string
  data: Blob
}

export interface RenderedCard {
  /** Rendered markers, keyed by name without braces. */
  markers: Record<string, string>
  files: MediaFile[]
}

export interface Yomitan {
  /** Tokens for each text. The surfaces of a text's tokens join back into the text. */
  tokenize: (texts: string[], scanLength: number, signal?: AbortSignal) => Promise<Token[][]>
  /** Definitions for each word; null where the dictionaries have none. */
  define: (words: Headword[], signal?: AbortSignal) => Promise<(Definition | null)[]>
  /** Yomitan's own field values for a note type, or null if it has no format for it. */
  cardFields: (noteType: string, signal?: AbortSignal) => Promise<Record<string, string> | null>
  render: (word: Headword, markers: string[], signal?: AbortSignal) => Promise<RenderedCard>
}

const list = (value: JsonValue | undefined): JsonValue[] => (Array.isArray(value) ? value : [])
const objects = (value: JsonValue | undefined): JsonObject[] => list(value).filter(isJsonObject)
const string = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '')

async function post(action: string, body: JsonObject, signal?: AbortSignal): Promise<JsonValue> {
  const deadline = AbortSignal.timeout(60000)
  let response: Response
  try {
    // A string body is sent as text/plain: the API server can't answer the preflight request
    // that application/json would cause.
    response = await fetch(`${YOMITAN_URL}/${action}`, {
      method: 'POST',
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    })
  } catch (err) {
    if (signal?.aborted) throw err
    throw new YomitanUnavailable(
      deadline.aborted
        ? 'Yomitan stopped answering. Check that its browser is open.'
        : "Can't reach the Yomitan API. Check that it's installed, turned on in Yomitan's settings, and that Yomitan's browser is open.",
      { cause: err },
    )
  }
  if (!response.ok) throw new Error(`Yomitan couldn't answer "${action}" (${response.status}).`)
  return (await response.json()) as JsonValue
}

function rankOf(headword: JsonObject): number | null {
  for (const f of objects(headword.frequencies))
    if (f.frequencyMode === 'rank-based' && typeof f.frequency === 'number' && f.frequency > 0)
      return f.frequency
  return null
}

/** The tokens in one text's `tokenize` result. */
export function parseTokens(content: JsonValue | undefined): Token[] {
  return list(content).map((group) => {
    const segments = objects(group)
    // One list of headwords per matching dictionary entry, best match first.
    const headword = list(segments[0]?.headwords).flatMap((entry) => objects(entry))[0]
    return {
      surface: segments.map((s) => string(s.text)).join(''),
      headword: headword
        ? {
            term: string(headword.term),
            reading: string(headword.reading),
            rank: rankOf(headword),
          }
        : null,
    }
  })
}

const EXPRESSION_CODES = new Set(['exp', 'id', 'idiom', 'proverb', 'yoji'])
const GRAMMAR_DICTIONARY = /文法|文型|grammar|dojg|bunpou/i

function walk(node: JsonValue | undefined, visit: (node: JsonObject) => boolean): void {
  if (Array.isArray(node)) for (const child of node) walk(child, visit)
  else if (node !== undefined && isJsonObject(node) && visit(node)) walk(node.content, visit)
}

const dataOf = (node: JsonObject): JsonObject =>
  node.data !== undefined && isJsonObject(node.data) ? node.data : {}

function plainText(node: JsonValue | undefined): string {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(plainText).join('')
  if (node === undefined || !isJsonObject(node) || node.tag === 'rt' || node.tag === 'rp') return ''
  if (typeof node.text === 'string') return node.text
  const inner = plainText(node.content)
  return ['li', 'div', 'br', 'p', 'tr'].includes(string(node.tag)) ? `${inner}; ` : inner
}

const tidy = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/(\s*;\s*)+/g, '; ')
    .replace(/^; |; $/g, '')
    .trim()

/** A definition's text, leaving out word classes and examples where they're marked. */
export function glossaryText(entry: JsonValue): string {
  const glossaries: string[] = []
  walk(entry, (node) => {
    if (dataOf(node).content !== 'glossary') return true
    glossaries.push(plainText(node.content))
    return false
  })
  return tidy(glossaries.length ? glossaries.join('; ') : plainText(entry))
}

/** What the dictionaries say about `word`, from the entries found for its term. */
export function parseDefinition(entries: JsonValue | undefined, word: Headword): Definition | null {
  const definitions = objects(entries)
    .filter((entry) =>
      objects(entry.headwords).some(
        (h) => h.term === word.term && (!word.reading || h.reading === word.reading),
      ),
    )
    .flatMap((entry) => objects(entry.definitions))
  if (!definitions.length) return null
  let expression = false
  let meaning = ''
  for (const definition of definitions) {
    if (GRAMMAR_DICTIONARY.test(string(definition.dictionary))) expression = true
    if (objects(definition.tags).some((t) => EXPRESSION_CODES.has(string(t.name))))
      expression = true
    walk(definition.entries, (node) => {
      if (EXPRESSION_CODES.has(string(dataOf(node).code))) expression = true
      return !expression
    })
    meaning ||= tidy(list(definition.entries).map(glossaryText).join('; '))
  }
  return { meaning: meaning.length > 200 ? meaning.slice(0, 200) + '…' : meaning, expression }
}

function decode(base64: string): Blob {
  const text = atob(base64)
  return new Blob([Uint8Array.from(text, (c) => c.charCodeAt(0))])
}

export const yomitan: Yomitan = {
  async tokenize(texts, scanLength, signal) {
    const reply = objects(await post('tokenize', { text: texts, scanLength }, signal))
    const tokens: Token[][] = texts.map((surface) => [{ surface, headword: null }])
    for (const result of reply)
      if (typeof result.index === 'number' && result.index in texts)
        tokens[result.index] = parseTokens(result.content)
    return tokens
  },

  async define(words, signal) {
    const reply = objects(await post('termEntries', { term: words.map((w) => w.term) }, signal))
    return words.map((word, i) => {
      const result = reply.find((r) => r.index === i)
      return parseDefinition(result?.dictionaryEntries, word)
    })
  },

  async cardFields(noteType, signal) {
    const formats = objects(await post('ankiCardFormats', {}, signal))
    const format = formats.find((f) => f.type === 'term' && f.model === noteType)
    if (!format?.fields || !isJsonObject(format.fields)) return null
    return Object.fromEntries(
      Object.entries(format.fields).map(([field, setting]) => [
        field,
        isJsonObject(setting) ? string(setting.value) : string(setting),
      ]),
    )
  },

  async render(word, markers, signal) {
    const ask = async (names: string[], maxEntries: number, includeMedia: boolean) => {
      const body = { text: word.term, type: 'term', markers: names, maxEntries, includeMedia }
      const reply = await post('ankiFields', body, signal)
      return isJsonObject(reply) ? reply : {}
    }
    // Media is fetched for every entry asked for, so find the right entry without it first.
    const index = objects((await ask(['expression', 'reading'], 8, false)).fields).findIndex(
      (f) => f.expression === word.term && (!f.reading || f.reading === word.reading),
    )
    if (index === -1) throw new Error('No dictionary entry found')
    const reply = await ask(markers, index + 1, true)
    const fields = objects(reply.fields)[index] ?? {}
    const rendered = Object.fromEntries(markers.map((m) => [m, string(fields[m])]))
    const used = Object.values(rendered).join('')
    const files = [...objects(reply.dictionaryMedia), ...objects(reply.audioMedia)]
      .map((f) => ({ filename: string(f.ankiFilename), content: string(f.content) }))
      .filter((f) => f.filename && f.content && used.includes(f.filename))
      .map((f) => ({ filename: f.filename, data: decode(f.content) }))
    return { markers: rendered, files }
  },
}
