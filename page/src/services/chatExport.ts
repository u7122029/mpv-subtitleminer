// The AI help without an API key: one prompt to paste into any chat app, holding the
// instructions, the words and the lines, and a reader for the reply that's pasted back.
import { highlightTask, parseHighlights, type Highlight } from './aiHighlights.ts'
import { isJsonObject, type JsonValue } from '../types/json.ts'
import type { ListSchema } from './aiRequest'
import { parseProblems, wordCheckTask, type WordProblem, type WordToCheck } from './aiWordCheck.ts'

/** What to ask about. A null part is left out. */
export interface ChatQuestion {
  words: readonly WordToCheck[] | null
  lines: readonly string[] | null
  /** Language code for the reasons and explanations. */
  explainIn: string
}

export interface ChatAnswer {
  problems: WordProblem[]
  picks: Highlight[]
}

export function chatPrompt({ words, lines, explainIn }: ChatQuestion): string {
  const tasks = [
    ...(words ? [wordCheckTask(words, explainIn)] : []),
    ...(lines ? [highlightTask(lines, explainIn)] : []),
  ]
  const schema: ListSchema = {
    type: 'object',
    properties: Object.fromEntries(tasks.flatMap((t) => Object.entries(t.schema.properties))),
    required: tasks.flatMap((t) => Object.keys(t.schema.properties)),
    additionalProperties: false,
  }
  const sections = tasks.map(
    ({ system, user }, i) =>
      `${tasks.length > 1 ? `# Task ${i + 1}` : '# Task'}\n\n${system}\n\n${user}`,
  )
  return `I'm learning a language from a show's subtitles and making flashcards from them. Please do the ${tasks.length > 1 ? 'two tasks' : 'task'} below. A program will read your reply, so the format matters.

# How to reply

- Reply with one JSON object in a code block and nothing else. It has to follow this JSON Schema:

${JSON.stringify(schema)}

- Go through every entry yourself, to the end of the list. Don't write code to do it, search the web, or stop early to ask me whether to go on.
- Put all the results in one reply. Don't shorten it with "..." or leave some for later.

${sections.join('\n\n')}
`
}

/** The JSON object in a reply, which may have text or a code block's marks around it. */
function jsonIn(reply: string): string {
  const block = /```\w*\s*(\{[\s\S]*?\})\s*```/.exec(reply)?.[1]
  const json = block ?? reply.slice(Math.max(0, reply.indexOf('{')), reply.lastIndexOf('}') + 1)
  let value: JsonValue = null
  try {
    value = JSON.parse(json) as JsonValue
  } catch {
    // Reported below.
  }
  if (!isJsonObject(value) || !(Array.isArray(value.problems) || Array.isArray(value.picks)))
    throw new Error(
      "That reply isn't in the expected format, or part of it is missing. Copy the whole code block, or ask the chat to send the complete JSON again.",
    )
  return json
}

export function parseChatReply(reply: string, { words, lines }: ChatQuestion): ChatAnswer {
  const json = jsonIn(reply)
  return {
    problems: words ? parseProblems(json, words) : [],
    picks: lines ? parseHighlights(json, lines.length) : [],
  }
}
