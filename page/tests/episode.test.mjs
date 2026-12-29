import assert from 'node:assert/strict'
import test from 'node:test'
import { useEpisodeMining } from '../src/composables/useEpisodeMining.ts'
import { useTranscripts } from '../src/composables/useTranscripts.ts'
import { findHighlights, highlightTask, parseHighlights } from '../src/services/aiHighlights.ts'
import { aiService, storeApiKey } from '../src/services/aiProviders.ts'
import { checkWords } from '../src/services/aiWordCheck.ts'
import { localBaseUrl } from '../src/services/openAiChat.ts'
import { AnkiUnavailable, existingValues } from '../src/services/ankiConnect.ts'
import { cloneSettings, defaultSettings } from '../src/services/settings.ts'
import { parseDefinition, parseTokens, yomitan } from '../src/services/yomitan.ts'
import { collectWords, deckNameFrom } from '../src/utils/episode.ts'
import { readFileSync } from 'node:fs'
import { fakeAnki, fakeYomitan } from './fakes/episode.mjs'

const server = JSON.parse(
  readFileSync(new URL('../../protocol/messages.json', import.meta.url), 'utf8'),
)

const line = (id, subtitle, track = 'primary', style = 'Default') => ({
  id,
  subtitle,
  track,
  style,
  name: '',
  time_pos: id,
  sub_start: id,
  sub_end: id + 1,
  sourcePort: 1,
  session: 's',
  uid: `1-s-${track}-${id}`,
})

const DICTIONARY = {
  猫: { meaning: 'cat' },
  が: { meaning: 'subject marker' },
  気にする: { meaning: 'to mind', expression: true },
  気: { meaning: 'spirit' },
  に: { meaning: 'at' },
  走った: { term: '走る', meaning: 'to run' },
}
const LINES = [
  line(1, '猫が\n走った'),
  line(2, '猫が気にする'),
  line(3, '看板', 'primary', 'Signs'),
  line(1, 'The <cat> ran', 'secondary'),
]

function setup({
  existing = [],
  lines = LINES,
  warning = null,
  highlights,
  check,
  ...episode
} = {}) {
  const settings = cloneSettings(defaultSettings)
  Object.assign(settings.anki.word, {
    noteType: 'Word',
    frontField: 'Expression',
    sentenceField: 'Sentence',
    secondaryField: 'Translation',
    audioField: 'Audio',
    imageField: 'Picture',
  })
  Object.assign(settings.anki.sentence, { noteType: 'Sentence', primaryField: 'Sentence' })
  Object.assign(settings.episode, { aiProvider: 'anthropic' }, episode)
  const anki = fakeAnki(existing)
  const dictionary = fakeYomitan(DICTIONARY)
  const loads = []
  const deps = {
    anki,
    yomitan: dictionary,
    highlights: highlights ?? (async () => ({ picks: [], skipped: 0 })),
    checkWords: check ?? (async () => ({ problems: [], skipped: 0 })),
    transcript: async () => ({ lines, warning }),
    source: () => ({ title: 'My "Show"', metadata: 'source:Show', translationLanguage: 'en' }),
    settings: () => settings,
    fieldsFor: (type) =>
      type === 'Word'
        ? ['Expression', 'Glossary', 'Sentence', 'Translation', 'Audio', 'Picture', 'Notes']
        : ['Sentence', 'Notes'],
    isVisible: (l) => l.style !== 'Signs',
    cleanSentence: (t) => t,
    cleanSecondary: (t) => t,
    loadMedia: async (l, type) => {
      loads.push(`${type} ${l.id}`)
      return { data: new Blob(['a']), extension: type === 'audio' ? 'mp3' : 'jpg' }
    },
    busy: () => false,
  }
  const mining = useEpisodeMining(deps)
  mining.resetDeck()
  return { mining, anki, dictionary, settings, loads, deps }
}
const terms = (mining) => mining.findings.value.map((f) => f.term ?? f.text)

test('a search lists new words and expressions in order, with the words inside them', async () => {
  const { mining, anki } = setup()
  assert.equal(await mining.search(), true)
  assert.deepEqual(terms(mining), ['猫', '走る', '気にする', '気'])
  const [cat, run, mind] = mining.findings.value
  assert.deepEqual(
    [cat.count, cat.line.text, cat.line.translation],
    [2, '猫が 走った', 'The <cat> ran'],
  )
  assert.deepEqual([run.surface, run.offset], ['走った', 3])
  assert.equal(mind.kind, 'expression')
  assert.equal(mining.selected.value.size, 4)
  assert.equal(anki.scopes[0], '')
  assert.equal(anki.notes.length, 0)
})

test('new can mean anywhere in Anki or only the chosen deck', async () => {
  const known = setup({ existing: ['猫'], newMeans: 'this-deck' })
  assert.equal(known.mining.deck.value, 'My Show')
  await known.mining.search()
  assert.ok(!terms(known.mining).includes('猫'))
  assert.equal(known.anki.scopes[0], 'My Show')
  assert.equal(known.mining.outdated.value, false)
  known.mining.deck.value = 'Other'
  assert.equal(known.mining.outdated.value, true)
  await known.mining.search()
  await known.mining.add()
  assert.equal(known.anki.notes[0].duplicateDeck, 'Other')
})

test('expressions can be left out while keeping the words inside them', async () => {
  const { mining } = setup({ expressions: false })
  await mining.search()
  assert.deepEqual(terms(mining), ['猫', '走る', '気'])
})

test('adding fills Yomitan fields, the line, its translation and shared media', async () => {
  const { mining, anki, loads } = setup()
  await mining.search()
  mining.selected.value = new Set(
    mining.findings.value.filter((f) => ['猫', '走る'].includes(f.term)).map((f) => f.id),
  )
  await mining.add()
  assert.deepEqual(anki.decks, ['My Show'])
  assert.equal(anki.notes.length, 2)
  const { deck, noteType, fields, duplicateDeck } = anki.notes[1]
  assert.deepEqual([deck, noteType, duplicateDeck], ['My Show', 'Word', undefined])
  assert.equal(fields.Expression, '走る')
  assert.equal(fields.Glossary, '<i>走る</i><img src="d-1.png">')
  assert.equal(fields.Sentence, '猫が <b>走った</b>')
  assert.equal(fields.Translation, 'The &lt;cat&gt; ran')
  assert.match(fields.Audio, /^\[sound:mpv_subtitleminer_1_.+\.mp3\]$/)
  assert.match(fields.Picture, /^<img src="mpv_subtitleminer_1_.+\.jpg">$/)
  assert.equal(fields.Notes, '')
  // Both words come from line 1, so its media is made once.
  assert.deepEqual(loads.sort(), ['audio 1', 'thumbnail 1'])
  assert.deepEqual(terms(mining), ['気にする', '気'])
  assert.equal(mining.result.value.noteIds.length, 2)
})

test('duplicates are counted, other failures listed, and losing Anki stops the run', async () => {
  const { mining, anki } = setup({ media: false })
  await mining.search()
  anki.beforeAdd = ({ Expression }) => {
    if (Expression === '猫')
      throw new Error('[addNote] cannot create note because it is a duplicate')
    if (Expression === '走る') throw new Error('odd field')
    if (Expression === '気') throw new AnkiUnavailable('gone')
  }
  await mining.add()
  const result = mining.result.value
  assert.deepEqual([result.noteIds.length, result.duplicates], [1, 1])
  assert.deepEqual(result.failures, [{ label: '走る', reason: 'odd field' }])
  assert.equal(result.stopped, 'gone')
  // What wasn't added stays selected for another try.
  assert.deepEqual(terms(mining), ['走る', '気'])
  assert.equal(mining.selected.value.size, 2)
  anki.beforeAdd = () => {}
  await mining.add()
  assert.equal(anki.notes.length, 3)
})

test('without a review one call adds everything, and a failed search adds nothing', async () => {
  const { mining, anki } = setup({ media: false })
  await mining.searchAndAdd()
  assert.equal(anki.notes.length, 4)
  const broken = setup({ lines: [] })
  await broken.mining.searchAndAdd()
  assert.match(broken.mining.error.value, /No subtitle lines/)
  assert.deepEqual(broken.anki.decks, [])
})

test('cancelling stops between cards', async () => {
  const { mining, anki } = setup({ media: false })
  await mining.search()
  anki.beforeAdd = () => mining.cancel()
  await mining.add()
  assert.equal(anki.notes.length, 1)
  assert.equal(mining.result.value.stopped, 'Cancelled.')
  assert.equal(mining.findings.value.length, 3)
})

test('AI picks become sentence cards, and losing them keeps the words', async () => {
  const pick = {
    first: 0,
    last: 1,
    kind: 'context',
    phrase: '猫が',
    meaning: 'the cat',
    explanation: 'Implied & omitted.',
  }
  const { mining, anki } = setup({
    ai: true,
    media: false,
    highlights: async () => ({ picks: [pick, pick], skipped: 1 }),
  })
  await mining.search()
  const sentences = mining.findings.value.filter((f) => f.kind === 'sentence')
  assert.equal(sentences.length, 1)
  assert.match(mining.warnings.value[0], /no usable reply for 1 of 2 lines/)
  mining.selected.value = new Set([sentences[0].id])
  await mining.add()
  assert.deepEqual(anki.notes[0].fields, {
    Notes: '<b>猫が</b>: the cat<br>Implied &amp; omitted.',
    Sentence: '猫が 走った 猫が気にする',
  })
  const failing = setup({
    ai: true,
    highlights: async () => {
      throw new Error('no key')
    },
  })
  await failing.mining.search()
  assert.equal(failing.mining.findings.value.length, 4)
  assert.deepEqual(failing.mining.warnings.value, ['No AI picks: no key'])
})

test('checked words are flagged or get a reading that the dictionary has', async () => {
  let asked
  const check = async (words) => {
    asked = words
    return {
      problems: [
        { index: 0, reading: '', reason: 'a name' },
        { index: 1, reading: 'ハシル', reason: 'r' },
        { index: 1, reading: 'はしった', reason: 'conjugated' },
        { index: 3, reading: 'け', reason: 'r' },
      ],
      skipped: 0,
    }
  }
  const { mining, dictionary, anki } = setup({ aiCheck: true, check, media: false })
  const define = dictionary.define
  dictionary.define = async (words) =>
    (await define(words)).map((d, i) => (['', 'はしる'].includes(words[i].reading) ? d : null))
  await mining.search()
  const [cat, run, mind, spirit] = mining.findings.value
  assert.deepEqual([asked[1].before, asked[1].surface, asked[1].after], ['猫が ', '走った', ''])
  assert.equal(cat.flagged, 'a name')
  assert.deepEqual([run.reading, run.readingWas, run.flagged], ['はしる', '', undefined])
  assert.equal(spirit.flagged, 'Read け here. r')
  assert.deepEqual([...mining.selected.value], [run.id, mind.id])
  await mining.add()
  assert.equal(anki.notes.length, 2)
  assert.deepEqual(terms(mining), ['猫', '気'])
})

test('a reading in brackets after a name is not a word', () => {
  const token = (surface) => ({ surface, headword: { term: surface, reading: '', rank: null } })
  const found = (text, ...surfaces) => {
    const uses = new Map()
    collectWords(uses, { msg: line(1, text), text, translation: '' }, surfaces.map(token))
    return [...uses.values()].map((u) => u.term)
  }
  assert.deepEqual(
    found('（五条(ごじょう)）おはよう', '（', '五条', '(', 'ごじょう', ')）', 'おはよう'),
    ['五条', 'おはよう'],
  )
  assert.deepEqual(found('え（わらう）', 'え（', 'わらう', '）'), ['え（', 'わらう'])
})

const HELP_BY_HAND = { ai: true, aiCheck: true, aiProvider: 'chat', media: false }
const chatReplyOf = (problems, picks) =>
  `Here you go:\n\`\`\`json\n${JSON.stringify({ problems, picks }, null, 2)}\n\`\`\`\nEnjoy {these}!`
const CHAT_PROBLEM = {
  number: 1,
  word: '猫',
  problem: 'not_this_word',
  reading: '',
  reason: 'name',
}
const CHAT_PICK = {
  ...{ first_line: 2, last_line: 2, kind: 'expression', phrase: '気にする' },
  ...{ meaning: 'm', explanation: 'e' },
}

test('a chat prompt holds the instructions, words and lines that were asked for', async () => {
  const never = async () => assert.fail('called a service')
  const { mining, settings } = setup({ ...HELP_BY_HAND, check: never, highlights: never })
  assert.equal(mining.chatReady.value, false)
  await mining.search()
  assert.equal(mining.chatReady.value, true)
  const both = mining.chatPrompt()
  for (const part of [
    'two tasks',
    '"problems"',
    '"picks"',
    '【走った】',
    '2. 猫が気にする',
    ': en',
  ])
    assert.ok(both.includes(part), part)
  settings.episode.ai = false
  assert.doesNotMatch(mining.chatPrompt(), /"picks"|Task 1/)
})

test('a pasted chat reply flags words and adds lines, and works after adding some', async () => {
  const { mining, anki } = setup(HELP_BY_HAND)
  await mining.search()
  const mind = mining.findings.value.find((f) => f.term === '気にする')
  mining.selected.value = new Set([mind.id])
  await mining.add()
  const reply = chatReplyOf(
    [CHAT_PROBLEM, { ...CHAT_PROBLEM, number: 3, word: '気にする' }],
    [CHAT_PICK],
  )
  assert.equal(await mining.applyChatReply(reply), true)
  assert.deepEqual(terms(mining), ['猫', '走る', '猫が気にする', '気'])
  assert.equal(mining.findings.value[0].flagged, 'name')
  assert.deepEqual([...mining.selected.value], [mining.findings.value[2].id])
  assert.match(mining.notice.value, /flagged 1 word, corrected 0 readings, added 1 line to study/)
  // The same reply again changes nothing.
  await mining.applyChatReply(reply)
  assert.equal(mining.findings.value.length, 4)
  assert.equal(anki.notes.length, 1)
})

test('an unreadable chat reply is an error that keeps the list', async () => {
  const { mining } = setup(HELP_BY_HAND)
  await mining.search()
  for (const reply of ['Sure! Shall I go on?', '{"problems": [{"number": 1,', '{"other": []}']) {
    assert.equal(await mining.applyChatReply(reply), false)
    assert.match(mining.error.value, /expected format/)
    assert.equal(mining.phase.value, 'ready')
    assert.equal(mining.selected.value.size, 4)
  }
})

test('a list found with another service can be taken to a chat without searching again', async () => {
  const check = async () => {
    throw new Error('no key')
  }
  const { mining, settings } = setup({ aiCheck: true, aiProvider: 'xai', check })
  await mining.search()
  settings.episode = { ...settings.episode, aiProvider: 'openai' }
  // The settings aren't reactive here, so make the page look again.
  mining.phase.value = 'idle'
  mining.phase.value = 'ready'
  assert.deepEqual([mining.outdated.value, mining.chatReady.value], [true, false])
  settings.episode = { ...settings.episode, aiProvider: 'chat' }
  mining.phase.value = 'idle'
  mining.phase.value = 'ready'
  assert.deepEqual([mining.outdated.value, mining.chatReady.value], [false, true])
  assert.equal(await mining.applyChatReply(chatReplyOf([CHAT_PROBLEM], [])), true)
  assert.equal(mining.findings.value[0].flagged, 'name')
})

test('one click waits for the chat', async () => {
  const { mining, anki } = setup(HELP_BY_HAND)
  await mining.searchAndAdd()
  assert.equal(anki.notes.length, 0)
  assert.match(mining.warnings.value[0], /ask your chat/)
})

test('one click adds nothing if the words could not be checked', async () => {
  for (const check of [
    async () => ({ problems: [], skipped: 2 }),
    async () => {
      throw new Error('no key')
    },
  ]) {
    const { mining, anki } = setup({ aiCheck: true, check })
    await mining.searchAndAdd()
    assert.equal(anki.notes.length, 0)
    assert.equal(mining.findings.value.length, 4)
    assert.match(mining.warnings.value.at(-1), /Nothing was added/)
  }
})

test('AI replies are checked against the lines', () => {
  const pick = {
    first_line: 1,
    last_line: 1,
    kind: 'grammar',
    phrase: 'a',
    meaning: 'b',
    explanation: 'c',
  }
  const reply = JSON.stringify({
    picks: [
      pick,
      { ...pick, first_line: 3, last_line: 3 },
      { ...pick, first_line: 0 },
      { ...pick, kind: 'other' },
      { ...pick, last_line: 1.5 },
    ],
  })
  assert.deepEqual(parseHighlights(reply, 2), [
    { first: 0, last: 0, kind: 'grammar', phrase: 'a', meaning: 'b', explanation: 'c' },
  ])
})

test('AI picks from poor sentences are left out', () => {
  const verdicts = ['good', 'plain', 'fragment', 'needs_scene']
  const picks = verdicts.map((verdict) => ({
    ...{ ...PICK, first_line: 1, last_line: 1 },
    ...{ verdict, phrase: verdict },
  }))
  const kept = parseHighlights(JSON.stringify({ picks }), 1)
  assert.deepEqual(kept, [{ ...PICK, phrase: 'good', first: 0, last: 0 }])
  const { properties, required } = highlightTask(['a'], 'en').schema.properties.picks.items
  assert.deepEqual(properties.verdict.enum, verdicts)
  assert.ok(required.includes('verdict'))
})

test('the AI request sends numbered lines and reads a streamed reply', async (t) => {
  const picks = [
    { first_line: 2, last_line: 2, kind: 'grammar', phrase: 'b', meaning: 'm', explanation: 'e' },
  ]
  let stopReason = 'end_turn'
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, { body, headers }) => {
    requests.push({ url: String(url), body: JSON.parse(body), headers: new Headers(headers) })
    const events = [
      {
        type: 'message_start',
        message: {
          id: 'm',
          type: 'message',
          role: 'assistant',
          model: 'claude',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: JSON.stringify({ picks }) },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: { output_tokens: 1 },
      },
      { type: 'message_stop' },
    ]
    const text = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
    return new Response(text, { headers: { 'content-type': 'text/event-stream' } })
  })
  const { signal } = new AbortController()
  const service = { provider: 'anthropic', apiKey: 'test-key', localUrl: '', localModel: '' }
  const { picks: found } = await findHighlights(['a', 'b'], service, 'en', signal)
  assert.deepEqual([found.length, found[0].first, found[0].kind], [1, 1, 'grammar'])
  const [{ url, body, headers }] = requests
  assert.match(url, /^https:\/\/api\.anthropic\.com\/v1\/messages/)
  assert.equal(headers.get('authorization'), 'Bearer test-key')
  assert.equal(headers.get('anthropic-dangerous-direct-browser-access'), 'true')
  assert.match(body.messages[0].content, /1\. a\n2\. b/)
  assert.equal(body.stream, true)
  stopReason = 'refusal'
  await assert.rejects(findHighlights(['a', 'b'], service, 'en', signal), /refusal/)
})

const PICK = { kind: 'grammar', phrase: 'b', meaning: 'm', explanation: 'e' }
const allGood = (count) =>
  Array.from({ length: count }, (_, i) => ({ number: i + 1, verdict: 'good' }))
/** Answers chat requests with `reply(body)`: a Response, or a finish reason and picks.
 *  A local model's second look at its picks goes to `review`, and is kept in `requests.reviews`. */
function fakeChat(t, reply, review = allGood) {
  const requests = Object.assign([], { reviews: [] })
  t.mock.method(globalThis, 'fetch', async (url, { body, headers }) => {
    const request = { url: String(url), body: JSON.parse(body), headers: new Headers(headers) }
    const { reviews } = request.body.response_format.json_schema.schema.properties
    ;(reviews ? requests.reviews : requests).push(request)
    const answer = reviews
      ? { text: JSON.stringify({ reviews: review(reviews.maxItems) }) }
      : reply(request.body, requests.length)
    if (answer instanceof Response) return answer
    const { finish = 'stop', picks = [], text = JSON.stringify({ picks }) } = answer
    const chunk = (choice) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`
    const bytes = new TextEncoder().encode(
      chunk({ delta: { role: 'assistant', content: null }, finish_reason: null }) +
        chunk({ delta: { content: text }, finish_reason: null }) +
        chunk({ delta: {}, finish_reason: finish }) +
        'data: {"choices":[],"usage":{}}\n\ndata: [DONE]\n\n',
    )
    // Cut up without regard for lines or characters, as a network does.
    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7))
        controller.close()
      },
    })
    return new Response(stream)
  })
  return requests
}
const serviceFor = (provider, rest) => ({
  provider,
  apiKey: 'test-key',
  localUrl: '127.0.0.1:9931/',
  localModel: '',
  ...rest,
})
const { signal: live } = new AbortController()

test('ChatGPT and Grok get the same request at their own addresses', async (t) => {
  const picks = [{ ...PICK, first_line: 2, last_line: 2, phrase: '気' }]
  const requests = fakeChat(t, () => ({ picks }))
  for (const provider of ['openai', 'xai']) {
    const found = await findHighlights(['a', '気'], serviceFor(provider), 'en', live)
    assert.deepEqual([found.picks[0].first, found.picks[0].phrase], [1, '気'])
  }
  const [openai, xai] = requests
  assert.equal(openai.url, 'https://api.openai.com/v1/chat/completions')
  assert.equal(xai.url, 'https://api.x.ai/v1/chat/completions')
  assert.equal(xai.headers.get('authorization'), 'Bearer test-key')
  assert.match(openai.body.model, /^gpt/)
  assert.match(xai.body.model, /^grok/)
  assert.equal(openai.body.store, false)
  assert.equal(openai.body.response_format.json_schema.strict, true)
  assert.match(openai.body.messages[1].content, /1\. a\n2\. 気/)
})

test('AI service errors say what to do, without repeating the key', async (t) => {
  const answers = [
    [
      401,
      { error: { message: 'Incorrect API key provided: te**ey.' } },
      /^OpenAI rejected the API/,
    ],
    [400, { error: 'Incorrect API key provided.' }, /^OpenAI rejected the API key\.$/],
    [429, { error: { message: 'You exceeded your quota.' } }, /^OpenAI: You exceeded your quota/],
    [503, null, /^OpenAI: error 503$/],
  ]
  fakeChat(t, (_, n) => {
    const [status, body] = answers[n - 1]
    return new Response(body && JSON.stringify(body), { status })
  })
  for (const [, , expected] of answers)
    await assert.rejects(findHighlights(['a'], serviceFor('openai'), 'en', live), (err) =>
      expected.test(err.message),
    )
})

test('a local model gets the episode in parts, and one bad part keeps the rest', async (t) => {
  const lines = Array.from({ length: 200 }, (_, i) => `line ${i}`)
  const requests = fakeChat(t, (_, n) =>
    n === 2
      ? { finish: 'length', text: '{"picks":[' }
      : { picks: [{ ...PICK, first_line: 5, last_line: 6, phrase: `line ${n === 1 ? 4 : 164}` }] },
  )
  const progress = []
  const local = serviceFor('local', { apiKey: '' })
  const found = await findHighlights(lines, local, 'en', live, (done) => progress.push(done))
  assert.deepEqual(
    found.picks.map((p) => [p.first, p.last]),
    [
      [4, 5],
      [164, 165],
    ],
  )
  assert.equal(found.skipped, 80)
  assert.deepEqual(progress, [0, 80, 160])
  assert.equal(requests[0].url, 'http://127.0.0.1:9931/v1/chat/completions')
  assert.equal(requests[0].headers.get('authorization'), null)
  assert.equal('model' in requests[0].body, false)
  assert.match(requests[2].body.messages[1].content, /\n1\. line 160\n/)
})

test('a local model looks at its picks again and keeps the good ones', async (t) => {
  const pick = { ...PICK, first_line: 1, last_line: 1 }
  const requests = fakeChat(
    t,
    () => ({ picks: ['a', 'b', 'c'].map((phrase) => ({ ...pick, phrase })) }),
    () => [
      { number: 1, verdict: 'plain' },
      { number: 2, verdict: 'good' },
    ],
  )
  const { picks } = await findHighlights(['a', 'b', 'c'], serviceFor('local'), 'en', live)
  // The third got no verdict, so it isn't known to be good.
  assert.deepEqual(
    picks.map((p) => [p.phrase, p.first]),
    [['b', 1]],
  )
  const [first, second] = [requests[0].body, requests.reviews[0].body]
  assert.equal(first.reasoning_effort, 'none')
  assert.equal('reasoning_effort' in second, false)
  assert.match(second.messages[1].content, /2\. b\n/)
})

test('a local pick with the wrong line number moves to the line with its phrase', async (t) => {
  const pick = { ...PICK, first_line: 3, last_line: 4 }
  fakeChat(t, () => ({
    picks: [
      { ...pick, phrase: 'cat' },
      { ...pick, phrase: 'c d' },
      { ...pick, phrase: 'missing' },
    ],
  }))
  const lines = ['a cat', 'the cat', 'c', 'd']
  const { picks } = await findHighlights(lines, serviceFor('local'), 'en', live)
  assert.deepEqual(
    picks.map((p) => [p.phrase, p.first, p.last]),
    [
      ['cat', 1, 1],
      ['c d', 2, 3],
    ],
  )
})

test('word problems are matched to the word they name', async (t) => {
  const word = (term, reading) => ({
    term,
    reading,
    meaning: 'm',
    before: '（',
    surface: term,
    after: '）',
  })
  const words = [word('互譲', 'ごじょう'), word('今日', 'こんにち'), word('猫', 'ねこ')]
  const problem = { problem: 'not_this_word', reading: '', reason: 'r' }
  const requests = fakeChat(t, () => ({
    text: JSON.stringify({
      problems: [
        { ...problem, number: 2, word: '互譲' },
        { ...problem, number: 2, word: '今日', problem: 'wrong_reading', reading: 'きょう' },
        { ...problem, number: 3, word: '猫', problem: 'wrong_reading', reading: 'ねこ' },
        { ...problem, number: 1, word: '犬' },
      ],
    }),
  }))
  const { problems } = await checkWords(words, serviceFor('local'), 'en', live)
  assert.deepEqual(problems, [
    { index: 0, reading: '', reason: 'r' },
    { index: 1, reading: 'きょう', reason: 'r' },
  ])
  assert.match(requests[0].body.messages[1].content, /1\. 互譲 \(ごじょう\): m\n {3}（【互譲】）/)
})

test('a check that rejects most words is ignored', async (t) => {
  const words = Array.from({ length: 12 }, (_, i) => ({
    ...{ term: `w${i}`, reading: '', meaning: '', before: '', surface: '', after: '' },
  }))
  fakeChat(t, () => ({
    text: JSON.stringify({
      problems: words.map((w, i) => ({
        ...{ number: i + 1, word: w.term, problem: 'not_this_word', reading: '', reason: 'r' },
      })),
    }),
  }))
  await assert.rejects(checkWords(words, serviceFor('openai'), 'en', live), /rejected most/)
})

test('a local server that is off, or never answers properly, is an error', async (t) => {
  const local = serviceFor('local')
  fakeChat(t, () => ({ text: 'not JSON' }))
  await assert.rejects(findHighlights(['a'], local, 'en', live), /expected format/)
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('Failed to fetch')
  })
  await assert.rejects(findHighlights(['a'], local, 'en', live), /llama-server is running/)
})

test('local addresses work however they are typed', () => {
  for (const typed of ['http://pc:1', 'pc:1/', ' http://pc:1/v1 ', 'http://pc:1/v1/'])
    assert.equal(localBaseUrl(typed), 'http://pc:1/v1')
})

test('each AI service keeps its own key, and only a local one works without', (t) => {
  const items = new Map()
  globalThis.localStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: (key) => items.delete(key),
  }
  t.after(() => delete globalThis.localStorage)
  const episode = (aiProvider) => ({ ...defaultSettings.episode, aiProvider })
  storeApiKey('openai', ' a ')
  assert.equal(aiService(episode('openai')).apiKey, 'a')
  assert.throws(() => aiService(episode('xai')), /xAI API key/)
  assert.equal(aiService(episode('local')).apiKey, '')
  assert.throws(() => aiService(episode('from a newer version')), /Anthropic API key/)
})

test('a new video clears the last search', async () => {
  const { mining } = setup()
  await mining.search()
  mining.reset()
  assert.equal(mining.phase.value, 'idle')
  assert.equal(mining.findings.value.length, 0)
})

test('Yomitan tokens take the best headword and its frequency rank', () => {
  const tokens = parseTokens([
    [
      {
        text: '大',
        reading: 'おお',
        headwords: [
          [
            {
              term: '大きい',
              reading: 'おおきい',
              frequencies: [
                { frequencyMode: 'occurrence-based', frequency: 9 },
                { frequencyMode: 'rank-based', frequency: 455 },
              ],
            },
          ],
        ],
      },
      { text: 'きい', reading: '' },
    ],
    [{ text: '、', reading: '' }],
  ])
  assert.deepEqual(tokens, [
    { surface: '大きい', headword: { term: '大きい', reading: 'おおきい', rank: 455 } },
    { surface: '、', headword: null },
  ])
})

test('expressions are recognised from Jitendex codes, tags and grammar dictionaries', () => {
  const word = { term: '気にする', reading: 'きにする', rank: null }
  const entry = (definition) => [{ headwords: [word], definitions: [definition] }]
  const jitendex = {
    type: 'structured-content',
    content: [
      { tag: 'span', data: { code: 'exp', content: 'part-of-speech-info' }, content: 'exp' },
      {
        tag: 'ul',
        data: { content: 'glossary' },
        content: [
          { tag: 'li', content: 'to mind' },
          { tag: 'li', content: 'to care about' },
        ],
      },
      { tag: 'div', data: { content: 'attribution' }, content: 'JMdict' },
    ],
  }
  assert.deepEqual(parseDefinition(entry({ entries: [jitendex] }), word), {
    meaning: 'to mind; to care about',
    expression: true,
  })
  const plain = (extra) =>
    parseDefinition(entry({ entries: ['to mind'], tags: [], ...extra }), word)
  assert.deepEqual(plain({}), { meaning: 'to mind', expression: false })
  assert.equal(plain({ tags: [{ name: 'exp' }] }).expression, true)
  assert.equal(plain({ dictionary: '日本語文法辞典' }).expression, true)
  assert.equal(parseDefinition(entry({ entries: [] }), { ...word, reading: 'x' }), null)
})

test('a render uses the matching entry and only the media its fields mention', async (t) => {
  const bodies = []
  t.mock.method(globalThis, 'fetch', async (url, { body, headers }) => {
    // Anything else would need a preflight, which the API server rejects.
    assert.equal(headers, undefined)
    bodies.push(JSON.parse(body))
    return Response.json({
      fields: [
        { expression: '解る', reading: 'わかる', audio: '[sound:a.mp3]' },
        { expression: '分かる', reading: 'わかる', audio: '[sound:b.mp3]' },
      ],
      dictionaryMedia: [{ ankiFilename: 'logo.png', content: 'YQ==' }],
      audioMedia: [{ ankiFilename: 'b.mp3', content: 'YQ==' }],
    })
  })
  const word = { term: '分かる', reading: 'わかる', rank: null }
  const card = await yomitan.render(word, ['audio'])
  assert.equal(card.markers.audio, '[sound:b.mp3]')
  assert.deepEqual(
    card.files.map((f) => f.filename),
    ['b.mp3'],
  )
  assert.deepEqual([bodies[0].includeMedia, bodies[1].includeMedia], [false, true])
  assert.equal(bodies[1].maxEntries, 2)
})

test('existing values are matched on the whole field', async (t) => {
  const queries = []
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const { action, params } = JSON.parse(body)
    if (action === 'findNotes') queries.push(params.query)
    const result =
      action === 'findNotes' ? [1] : [{ noteId: 1, fields: { 'My Word': { value: '<b>猫</b>' } } }]
    return Response.json({ result, error: null })
  })
  const known = await existingValues('Word', 'A::B', 'My Word', ['猫', '子猫', 'a_b'])
  assert.deepEqual([...known], ['猫'])
  assert.equal(
    queries[0],
    '"note:Word" "deck:A\\:\\:B" ("My Word:猫" or "My Word:子猫" or "My Word:a\\_b")',
  )
})

test('particles, punctuation and lone kana are not study words', () => {
  const token = (surface) => ({ surface, headword: { term: surface, reading: '', rank: null } })
  const uses = new Map()
  collectWords(uses, { text: '' }, ['は', 'ね', 'です', '。', '1', 'す', '猫'].map(token))
  assert.deepEqual(
    [...uses.values()].map((u) => [u.term, u.offset]),
    [['猫', 7]],
  )
})

test('deck names are safe for Anki', () => {
  assert.equal(deckNameFrom(' A::B "C" '), 'A:B C')
  assert.equal(deckNameFrom(''), 'Mined words')
})

test('transcript replies are matched to requests, apart from media errors', async () => {
  const sent = []
  const transcripts = useTranscripts((payload) => !!sent.push(payload))
  const { signal } = new AbortController()
  const pending = transcripts.request(1, 'session-1', signal)
  const { request_id } = sent[0]
  assert.equal(transcripts.receive({ ...server.server.media_error }, 1), false)
  assert.equal(transcripts.receive({ ...server.server.transcript, request_id }, 2), true)
  assert.equal(transcripts.receive({ ...server.server.transcript, request_id }, 1), true)
  const { lines, warning } = await pending
  assert.deepEqual(
    [lines[0].subtitle, lines[0].session, warning],
    ['こんにちは', 'session-1', null],
  )

  const old = transcripts.request(1, 'session-1', signal)
  const error = { type: 'media_error', request_id: sent[1].request_id, error: 'invalid request' }
  transcripts.receive(error, 1)
  await assert.rejects(old, /Update mpv-subtitleminer/)

  const controller = new AbortController()
  const cancelled = transcripts.request(1, 'session-1', controller.signal)
  controller.abort()
  await assert.rejects(cancelled, /Cancelled/)
  assert.deepEqual(sent.at(-1), { request: 'cancel', cancel_id: sent[2].request_id })
  const lost = transcripts.request(1, 'session-1', signal)
  transcripts.cancel(1, 'mpv disconnected.')
  await assert.rejects(lost, /mpv disconnected/)
})
