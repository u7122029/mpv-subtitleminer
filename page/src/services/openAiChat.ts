// OpenAI's Chat Completions format, which xAI and llama.cpp's server also accept.
import { isJsonObject, type JsonObject, type JsonValue } from '../types/json.ts'

export interface ChatEndpoint {
  /** Who answers, for error messages. */
  company: string
  /** Up to and including `/v1`. */
  baseUrl: string
  apiKey: string
  /** Shown when nothing answers at `baseUrl`. */
  unreachable: string
}

/** The model answered, but not with a whole reply. Asking about other lines can still work. */
export class IncompleteReply extends Error {}

/** `baseUrl` from an address as people type it: with or without http://, a slash or /v1. */
export function localBaseUrl(address: string): string {
  const typed = address.trim()
  const url = /^https?:\/\//i.test(typed) ? typed : `http://${typed}`
  return `${url.replace(/\/+$/, '').replace(/\/v1$/, '')}/v1`
}

const parse = (text: string): JsonValue => {
  try {
    return JSON.parse(text) as JsonValue
  } catch {
    return null
  }
}

// OpenAI and llama.cpp send { error: { message } }; xAI sends { error: 'message' }.
function errorIn(body: JsonValue): string {
  if (!isJsonObject(body) || !body.error) return ''
  const { error } = body
  if (typeof error === 'string') return error
  return isJsonObject(error) && typeof error.message === 'string' ? error.message : 'Unknown error'
}

async function failure(response: Response, { company, apiKey }: ChatEndpoint): Promise<Error> {
  const reason = errorIn(parse(await response.text()))
  // xAI answers 400 to a wrong key. The reason isn't shown, as it can repeat part of the key.
  if (response.status === 401 || /incorrect api key/i.test(reason))
    return new Error(apiKey ? `${company} rejected the API key.` : `${company} needs an API key.`)
  return new Error(`${company}: ${reason || `error ${response.status}`}`)
}

/** The data of each server-sent event in a response. */
async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  const reader = body.getReader()
  let pending = ''
  for (;;) {
    const { done, value } = await reader.read()
    pending += done ? '\n' : decoder.decode(value, { stream: true })
    const lines = pending.split('\n')
    pending = lines.pop() ?? ''
    for (const line of lines) if (line.startsWith('data:')) yield line.slice(5).trim()
    if (done) return
  }
}

/** Sends a chat request and returns the whole reply. Streamed, so a slow one can't time out. */
export async function chat(
  endpoint: ChatEndpoint,
  request: JsonObject,
  signal: AbortSignal,
): Promise<string> {
  const { company, baseUrl, apiKey, unreachable } = endpoint
  let response: Response
  try {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
      },
      body: JSON.stringify({ ...request, stream: true }),
      signal,
    })
  } catch (err) {
    if (signal.aborted) throw err
    throw new Error(unreachable, { cause: err })
  }
  if (!response.ok) throw await failure(response, endpoint)
  if (!response.body) throw new Error(`${company} sent an empty reply.`)

  let text = ''
  let finish = ''
  for await (const data of events(response.body)) {
    const event = parse(data)
    const error = errorIn(event)
    if (error) throw new Error(`${company}: ${error}`)
    const choice = isJsonObject(event) && Array.isArray(event.choices) ? event.choices[0] : null
    if (!choice || !isJsonObject(choice)) continue
    if (typeof choice.finish_reason === 'string') finish = choice.finish_reason
    const delta = choice.delta
    if (!delta || !isJsonObject(delta)) continue
    if (typeof delta.content === 'string') text += delta.content
    if (delta.refusal) finish = 'content_filter'
  }
  if (finish === 'length') throw new IncompleteReply(`${company} ran out of room for its reply.`)
  if (finish === 'content_filter') throw new IncompleteReply(`${company} declined to answer.`)
  if (finish !== 'stop') throw new Error(`${company} stopped before finishing its reply.`)
  return text
}
