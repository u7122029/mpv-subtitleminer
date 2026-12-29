// Sends one request to the user's AI service and returns its JSON reply.
import type { JsonObject, JsonValue } from '../types/json'
import { isJsonObject } from '../types/json.ts'
import type { AiService } from './aiProviders'
import { chat, IncompleteReply, localBaseUrl, type ChatEndpoint } from './openAiChat.ts'

const CLAUDE_MODEL = 'claude-opus-5-6'
const OPENAI_MODEL = 'gpt-6.2-sol'
const XAI_MODEL = 'grok-4.7'
const MAX_TOKENS = 64000
/** Stops a small model that repeats itself, with room for ones that always think first. */
const LOCAL_MAX_TOKENS = 6000
const LOCAL_MAX_THINKING_TOKENS = 12000

/** An object holding one list, which is the shape of every reply asked for. */
export interface ListSchema extends JsonObject {
  type: 'object'
  properties: Record<
    string,
    { type: 'array'; items: JsonObject; minItems?: number; maxItems?: number }
  >
}

export interface AiRequest {
  system: string
  user: string
  schema: ListSchema
  /** Let a local model think first, which is slower. The other services decide themselves. */
  think?: boolean
}

/** A schema for `{ [name]: [{ ...fields }] }`. */
export function listSchema(name: string, fields: Record<string, JsonObject>): ListSchema {
  return {
    type: 'object',
    properties: {
      [name]: {
        type: 'array',
        items: {
          type: 'object',
          properties: fields,
          required: Object.keys(fields),
          additionalProperties: false,
        },
      },
    },
    required: [name],
    additionalProperties: false,
  }
}

/** `schema` with limits on the list, as small models can go on listing the same things. */
export function limited(schema: ListSchema, maxItems: number, minItems = 0): ListSchema {
  const limits = { minItems, maxItems }
  const properties = Object.entries(schema.properties).map(([k, v]) => [k, { ...v, ...limits }])
  return { ...schema, properties: Object.fromEntries(properties) as ListSchema['properties'] }
}

// llama.cpp holds the reply to the schema but doesn't show it to the model.
const formatOf = (schema: ListSchema) =>
  `\n\nReply with JSON that follows this schema:\n${JSON.stringify(schema)}`

/** The objects in the list called `name` in a reply. */
export function parseList(reply: string, name: string): JsonObject[] {
  let parsed: JsonValue
  try {
    parsed = JSON.parse(reply) as JsonValue
  } catch (err) {
    throw new IncompleteReply("The AI's reply wasn't in the expected format.", { cause: err })
  }
  const list = isJsonObject(parsed) ? parsed[name] : null
  return Array.isArray(list) ? list.filter(isJsonObject) : []
}

/**
 * Calls `work` for each part of `items`, carrying on past parts that get no usable reply
 * unless they all do. Returns how many items were in the parts that failed.
 */
export async function inParts<T>(
  items: readonly T[],
  size: number,
  work: (part: readonly T[], start: number) => Promise<void>,
  onProgress: (done: number, total: number) => void,
): Promise<number> {
  let skipped = 0
  for (let start = 0; start < items.length; start += size) {
    if (size < items.length) onProgress(start, items.length)
    const part = items.slice(start, start + size)
    try {
      await work(part, start)
    } catch (err) {
      if (!(err instanceof IncompleteReply)) throw err
      skipped += part.length
      if (skipped === items.length) throw err
    }
  }
  return skipped
}

async function askClaude(
  { system, user, schema }: AiRequest,
  apiKey: string,
  signal: AbortSignal,
): Promise<string> {
  const { default: Anthropic } = await import('@anthropic-ai/sdk')
  // The key is the user's own, kept in their browser and only sent to Anthropic.
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true })
  try {
    const stream = client.beta.messages.stream(
      {
        model: CLAUDE_MODEL,
        max_tokens: MAX_TOKENS,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
        system,
        messages: [{ role: 'user', content: user }],
      },
      { signal },
    )
    const message = await stream.finalMessage()
    if (message.stop_reason !== 'end_turn')
      throw new Error(`Claude stopped early (${message.stop_reason}).`)
    return message.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
  } catch (err) {
    if (signal.aborted) throw err
    if (err instanceof Anthropic.AuthenticationError)
      throw new Error('Anthropic rejected the API key.', { cause: err })
    if (err instanceof Anthropic.RateLimitError)
      throw new Error('Anthropic rate limit reached. Try again in a minute.', { cause: err })
    if (err instanceof Anthropic.APIConnectionError)
      throw new Error("Couldn't reach Anthropic.", { cause: err })
    throw err
  }
}

export function ask(service: AiService, request: AiRequest, signal: AbortSignal): Promise<string> {
  const { provider, apiKey } = service
  if (provider === 'anthropic') return askClaude(request, apiKey, signal)
  const local = provider === 'local'
  const { system, user, schema } = request
  const body = {
    messages: [
      { role: 'system', content: local ? system + formatOf(schema) : system },
      { role: 'user', content: user },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'reply', strict: true, schema },
    },
  }
  if (local) {
    const baseUrl = localBaseUrl(service.localUrl)
    const endpoint: ChatEndpoint = {
      company: 'llama.cpp',
      baseUrl,
      apiKey,
      unreachable: `Couldn't reach llama.cpp at ${baseUrl}. Check that llama-server is running and the address is right.`,
    }
    const model = service.localModel.trim()
    return chat(
      endpoint,
      {
        ...body,
        ...(model && { model }),
        max_tokens: request.think ? LOCAL_MAX_THINKING_TOKENS : LOCAL_MAX_TOKENS,
        // Thinking takes minutes per episode on a home computer. Older servers only know
        // the second form.
        ...(!request.think && {
          reasoning_effort: 'none',
          chat_template_kwargs: { enable_thinking: false },
        }),
      },
      signal,
    )
  }
  const openai = provider === 'openai'
  const company = openai ? 'OpenAI' : 'xAI'
  return chat(
    {
      company,
      baseUrl: openai ? 'https://api.openai.com/v1' : 'https://api.x.ai/v1',
      apiKey,
      unreachable: `Couldn't reach ${company}.`,
    },
    {
      ...body,
      model: openai ? OPENAI_MODEL : XAI_MODEL,
      max_completion_tokens: MAX_TOKENS,
      reasoning_effort: 'medium',
      // Keeps the subtitles out of the logs in the user's OpenAI account.
      ...(openai && { store: false }),
    },
    signal,
  )
}
