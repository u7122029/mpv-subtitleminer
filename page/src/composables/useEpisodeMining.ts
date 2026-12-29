// Mining a whole episode: reads the subtitle track, finds the words, expressions and
// sentences that aren't in Anki yet, and makes cards for the ones that are kept.
import { computed, ref, shallowRef, type ComputedRef, type Ref } from 'vue'
import { AnkiUnavailable } from '../services/ankiConnect.ts'
import type { Highlight, HighlightResult } from '../services/aiHighlights'
import type { WordCheckResult, WordProblem, WordToCheck } from '../services/aiWordCheck'
import { rejectsMost } from '../services/aiWordCheck.ts'
import { chatPrompt, parseChatReply, type ChatQuestion } from '../services/chatExport.ts'
import { AI_PROVIDERS, providerOf } from '../services/aiProviders.ts'
import { copySentenceConfig, copyWordConfig } from '../services/mining.ts'
import { YomitanUnavailable, type Definition, type Yomitan } from '../services/yomitan.ts'
import type { AnkiSettings, EpisodeSettings } from '../types/settings'
import type { EncodedMedia, SubtitleMessage } from '../types/subtitles'
import {
  SCAN_LENGTH,
  collectWords,
  deckNameFrom,
  fieldTemplates,
  mergeWords,
  sentenceCardFields,
  sentenceFindings,
  wordCardFields,
  wordKey,
  yomitanMarkers,
  type CardMedia,
  type EpisodeLine,
  type Finding,
  type SentenceFinding,
  type WordFinding,
  type WordUse,
} from '../utils/episode.ts'
import { explanationFieldGuesses, guessField } from '../utils/fieldMapping.ts'
import { matchingTranslations } from '../utils/selection.ts'
import type { Transcript } from './useTranscripts'

/** Lines split per request: small enough to show progress and cancel quickly. */
const TOKENIZE_BATCH = 25
const DEFINE_BATCH = 10
/** Cards in a row that can fail before the run stops, as something is wrong for all. */
const MAX_FAILURES_IN_A_ROW = 5

export interface EpisodeAnki {
  existingValues: (
    noteType: string,
    deck: string,
    field: string,
    values: readonly string[],
    signal?: AbortSignal,
  ) => Promise<Set<string>>
  createDeck: (deck: string) => Promise<number>
  storeMedia: (filename: string, data: Blob) => Promise<string>
  addNote: (
    deck: string,
    noteType: string,
    fields: Record<string, string>,
    tags: string[],
    duplicateDeck?: string,
  ) => Promise<number>
}

export interface EpisodeDeps {
  anki: EpisodeAnki
  yomitan: Yomitan
  highlights: (
    lines: readonly string[],
    explainIn: string,
    signal: AbortSignal,
    onProgress: (done: number, total: number) => void,
  ) => Promise<HighlightResult>
  checkWords: (
    words: readonly WordToCheck[],
    explainIn: string,
    signal: AbortSignal,
    onProgress: (done: number, total: number) => void,
  ) => Promise<WordCheckResult>
  /** The whole subtitle track of the active player. */
  transcript: (signal: AbortSignal) => Promise<Transcript>
  /** The active player's video. Read once, when a search starts. */
  source: () => { title: string; metadata: string; translationLanguage: string }
  settings: () => { episode: EpisodeSettings; anki: AnkiSettings }
  fieldsFor: (noteType: string) => string[]
  /** Whether the timeline's style and name filters show a line. */
  isVisible: (line: SubtitleMessage) => boolean
  cleanSentence: (text: string) => string
  cleanSecondary: (text: string) => string
  loadMedia: (
    line: SubtitleMessage,
    type: 'audio' | 'thumbnail',
    end?: SubtitleMessage,
  ) => Promise<EncodedMedia>
  /** Another write to Anki is running. */
  busy: () => boolean
}

export interface Progress {
  label: string
  done: number
  total: number
}

export interface AddResult {
  deck: string
  noteIds: number[]
  /** Already in Anki when it came to adding them. */
  duplicates: number
  failures: { label: string; reason: string }[]
  /** Why the run ended before the last card, if it did. */
  stopped: string
}

export interface EpisodeMining {
  phase: Ref<'idle' | 'searching' | 'ready' | 'adding'>
  progress: Ref<Progress>
  findings: Ref<Finding[]>
  selected: Ref<Set<string>>
  /** Destination of the next run; starts as the video's title or the chosen deck. */
  deck: Ref<string>
  error: Ref<string>
  warnings: Ref<string[]>
  result: Ref<AddResult | null>
  /** The options changed in a way that the shown findings don't reflect. */
  outdated: ComputedRef<boolean>
  resetDeck: () => void
  /** Forgets the last search, for a different video. Does nothing while working. */
  reset: () => void
  /** Finds what's new. True if it finished. */
  search: () => Promise<boolean>
  add: () => Promise<void>
  /** Searches and adds everything found, unless the AI check that was asked for failed. */
  searchAndAdd: () => Promise<void>
  cancel: () => void
  /** The AI help is asked for by hand, and there are results to ask about. */
  chatReady: ComputedRef<boolean>
  /** What to paste into a chat app, instructions included. */
  chatPrompt: () => string
  /** Applies the chat's reply to the findings. True if it could be read. */
  applyChatReply: (reply: string) => Promise<boolean>
  /** What the last chat reply changed. */
  notice: Ref<string>
}

const message = (err: {} | null | undefined) =>
  err instanceof Error ? err.message : 'Unknown error'
const toCheck = ({ term, reading, meaning, surface, offset, line }: WordFinding): WordToCheck => ({
  term,
  reading,
  meaning,
  before: line.text.slice(0, offset),
  surface,
  after: line.text.slice(offset + surface.length),
})
const inEpisodeOrder = (list: Finding[]) =>
  list.sort(
    (a, b) =>
      a.line.msg.sub_start - b.line.msg.sub_start ||
      ('offset' in a ? a.offset : -1) - ('offset' in b ? b.offset : -1),
  )
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
const toHiragana = (text: string) =>
  text.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
const labelOf = (finding: Finding) => (finding.kind === 'sentence' ? finding.text : finding.term)

export function useEpisodeMining(deps: EpisodeDeps): EpisodeMining {
  const phase = ref<'idle' | 'searching' | 'ready' | 'adding'>('idle')
  const progress = ref<Progress>({ label: '', done: 0, total: 0 })
  const findings = shallowRef<Finding[]>([])
  const selected = ref(new Set<string>())
  const deck = ref('')
  const error = ref('')
  const warnings = ref<string[]>([])
  const result = shallowRef<AddResult | null>(null)
  // The video the findings came from, which may no longer be the one playing.
  let source = { title: '', metadata: '', translationLanguage: '' }
  const searchedWith = ref('')
  const searchedWithAi = ref('')
  /** Some words of the last search missed the AI check that was asked for. */
  let unchecked = false
  const notice = ref('')
  // What the last search found, as numbered in a chat prompt. Kept as it was, so a reply
  // still fits after some of the words are added.
  const searched = shallowRef<{ words: WordFinding[]; lines: EpisodeLine[] }>({
    words: [],
    lines: [],
  })

  /** The AI help that was chosen, if it's to be asked for in a chat. */
  function chatHelp() {
    const { episode } = deps.settings()
    const byHand = providerOf(episode) === 'chat'
    return { byHand, words: byHand && episode.aiCheck, lines: byHand && episode.ai }
  }
  let controller = new AbortController()

  const searchOptions = () => {
    const { episode, anki } = deps.settings()
    return JSON.stringify([
      episode.newMeans,
      episode.newMeans === 'this-deck' && deck.value,
      episode.expressions,
      anki.word.noteType,
      anki.word.frontField,
      anki.sentence.noteType,
      anki.sentence.primaryField,
    ])
  }
  /** The AI help that's part of a search. Help from a chat comes afterwards, so it isn't. */
  const aiOptions = () => {
    const { ai, aiCheck, aiProvider, aiLocalUrl, aiLocalModel } = deps.settings().episode
    if (providerOf(deps.settings().episode) === 'chat' || !(ai || aiCheck)) return ''
    return JSON.stringify([ai, aiCheck, aiProvider, aiLocalUrl, aiLocalModel])
  }
  const outdated = computed(
    () =>
      phase.value === 'ready' &&
      (searchedWith.value !== searchOptions() ||
        // Any list can be taken to a chat, whatever help it was found with.
        (!chatHelp().byHand && searchedWithAi.value !== aiOptions())),
  )

  function resetDeck() {
    const { episode } = deps.settings()
    deck.value = episode.deckMode === 'existing' ? episode.deck : deckNameFrom(deps.source().title)
  }

  function reset() {
    if (phase.value === 'searching' || phase.value === 'adding') return
    phase.value = 'idle'
    findings.value = []
    selected.value = new Set()
    error.value = ''
    warnings.value = []
    result.value = null
    notice.value = ''
    searched.value = { words: [], lines: [] }
    resetDeck()
  }

  const step = (label: string, done = 0, total = 0) => (progress.value = { label, done, total })

  async function readLines(signal: AbortSignal): Promise<EpisodeLine[]> {
    step('Reading the subtitle track')
    const transcript = await deps.transcript(signal)
    if (transcript.warning)
      warnings.value.push(`Cards won't have translations: ${transcript.warning}.`)
    const shown = transcript.lines.filter(deps.isVisible)
    const secondary = shown.filter((l) => l.track === 'secondary')
    return shown
      .filter((l) => l.track === 'primary')
      .map((msg) => ({
        msg,
        text: oneLine(deps.cleanSentence(msg.subtitle)),
        translation: matchingTranslations([msg], secondary)
          .map((l) => oneLine(deps.cleanSecondary(l.subtitle)))
          .join(' '),
      }))
      .filter((line) => line.text)
  }

  async function splitLines(lines: EpisodeLine[], signal: AbortSignal) {
    const uses = new Map<string, WordUse>()
    let recognised = false
    for (let i = 0; i < lines.length; i += TOKENIZE_BATCH) {
      step('Splitting lines into words', i, lines.length)
      const batch = lines.slice(i, i + TOKENIZE_BATCH)
      const texts = batch.map((l) => l.text)
      const tokens = await deps.yomitan.tokenize(texts, SCAN_LENGTH, signal)
      batch.forEach((line, j) => {
        recognised ||= !!tokens[j]?.some((t) => t.headword)
        collectWords(uses, line, tokens[j] ?? [])
      })
    }
    if (lines.length && !recognised)
      throw new Error(
        "Yomitan didn't recognise any words. Check that it's up to date and has a dictionary for this language turned on.",
      )
    return uses
  }

  /** The words in `uses` that aren't in Anki, with their meanings. */
  async function newWords(uses: WordUse[], signal: AbortSignal): Promise<WordFinding[]> {
    const { episode, anki } = deps.settings()
    const { noteType, frontField } = anki.word
    step('Checking Anki for words you have')
    const scope = episode.newMeans === 'this-deck' ? deck.value : ''
    const terms = [...new Set(uses.map((u) => u.term))]
    const known = await deps.anki.existingValues(noteType, scope, frontField, terms, signal)
    const fresh = uses.filter((u) => !known.has(u.term))
    const found: WordFinding[] = []
    for (let i = 0; i < fresh.length; i += DEFINE_BATCH) {
      step('Looking up new words', i, fresh.length)
      const batch = fresh.slice(i, i + DEFINE_BATCH)
      const definitions: (Definition | null)[] = await deps.yomitan.define(batch, signal)
      batch.forEach((use, j) => {
        const definition = definitions[j]
        if (definition)
          found.push({
            ...use,
            id: wordKey(use),
            kind: definition.expression ? 'expression' : 'word',
            meaning: definition.meaning,
          })
      })
    }
    return found
  }

  /** The words inside expressions, which the splitter matched as one piece. */
  async function wordsWithin(expressions: WordFinding[], signal: AbortSignal) {
    const inner = new Map<string, WordUse>()
    for (const [i, expression] of expressions.entries()) {
      step('Looking inside expressions', i, expressions.length)
      const { surface, line, offset, count } = expression
      if (surface.length < 2) continue
      const [tokens] = await deps.yomitan.tokenize([surface], surface.length - 1, signal)
      collectWords(inner, line, tokens ?? [], offset, count)
    }
    return inner
  }

  /** Flags words that AI says aren't in their line, and corrects readings. */
  async function check(words: WordFinding[], signal: AbortSignal): Promise<WordFinding[]> {
    const label = `Asking ${AI_PROVIDERS[providerOf(deps.settings().episode)].name} to check the words`
    step(label)
    const { problems, skipped } = await deps.checkWords(
      words.map(toCheck),
      source.translationLanguage || 'en',
      signal,
      (done, total) => step(label, done, total),
    )
    if (skipped) {
      unchecked = true
      warnings.value.push(`The AI couldn't check ${skipped} of ${words.length} words.`)
    }
    return mergeWords(await applyProblems(words, problems, signal))
  }

  /** `words` with the problems marked or corrected, in the same places. */
  async function applyProblems(
    words: readonly WordFinding[],
    problems: readonly WordProblem[],
    signal: AbortSignal,
  ): Promise<WordFinding[]> {
    const checked = [...words]
    const corrections: { index: number; reading: string; word: WordFinding }[] = []
    for (const { index, reading, reason } of problems) {
      const word = words[index]
      if (!word || (reading && toHiragana(reading) === toHiragana(word.reading))) continue
      // Models can give the reading of a conjugated form, so only the dictionary's word counts
      // for those.
      if (!reading || word.surface === word.term)
        checked[index] = { ...word, flagged: reading ? `Read ${reading} here. ${reason}` : reason }
      for (const candidate of new Set([reading, toHiragana(reading)]))
        if (candidate) corrections.push({ index, reading: candidate, word })
    }
    // A card can only be made for a reading the dictionaries have.
    for (let i = 0; i < corrections.length; i += DEFINE_BATCH) {
      step('Looking up corrected readings', i, corrections.length)
      const batch = corrections.slice(i, i + DEFINE_BATCH)
      const uses = batch.map(({ word, reading }) => ({ ...word, reading }))
      const definitions = await deps.yomitan.define(uses, signal)
      uses.forEach((use, j) => {
        const { index, word } = batch[j]!
        const meaning = definitions[j]?.meaning
        if (meaning === undefined || use.reading === word.reading) return
        // The rank belonged to the other reading.
        const fixed = { ...use, id: wordKey(use), meaning, rank: null, readingWas: word.reading }
        checked[index] = fixed
      })
    }
    return checked
  }

  async function pickSentences(
    lines: EpisodeLine[],
    signal: AbortSignal,
  ): Promise<SentenceFinding[]> {
    const label = `Asking ${AI_PROVIDERS[providerOf(deps.settings().episode)].name} for expressions and context`
    step(label)
    const { picks, skipped } = await deps.highlights(
      lines.map((l) => l.text),
      source.translationLanguage || 'en',
      signal,
      (done, total) => step(label, done, total),
    )
    if (skipped)
      warnings.value.push(
        `The AI gave no usable reply for ${skipped} of ${lines.length} lines, so some picks may be missing.`,
      )
    return newSentences(lines, picks, signal)
  }

  /** The picked sentences that aren't in Anki. */
  async function newSentences(
    lines: EpisodeLine[],
    picks: readonly Highlight[],
    signal: AbortSignal,
  ): Promise<SentenceFinding[]> {
    const { episode, anki } = deps.settings()
    const { noteType, primaryField } = anki.sentence
    const sentences = sentenceFindings(lines, picks)
    const known = await deps.anki.existingValues(
      noteType,
      episode.newMeans === 'this-deck' ? deck.value : '',
      primaryField,
      sentences.map((s) => s.text),
      signal,
    )
    return sentences.filter((s) => !known.has(s.text))
  }

  function checkSetup() {
    const { episode, anki } = deps.settings()
    if (!anki.word.noteType || !anki.word.frontField)
      throw new Error('Choose a note type and front field in Settings → Word mining first.')
    if (!deps.fieldsFor(anki.word.noteType).length)
      throw new Error("Can't find the word note type in Anki. Check that Anki is open.")
    if (episode.ai && (!anki.sentence.noteType || !anki.sentence.primaryField))
      throw new Error('AI picks need a note type in Settings → Sentence mining.')
    if (!deck.value.trim()) throw new Error('Choose a deck first.')
  }

  async function search(): Promise<boolean> {
    if (phase.value === 'searching' || phase.value === 'adding') return false
    controller = new AbortController()
    const { signal } = controller
    phase.value = 'searching'
    error.value = ''
    warnings.value = []
    result.value = null
    notice.value = ''
    findings.value = []
    selected.value = new Set()
    unchecked = false
    step('Starting')
    try {
      checkSetup()
      const { episode } = deps.settings()
      const options = searchOptions()
      const helpOptions = aiOptions()
      source = deps.source()
      const lines = await readLines(signal)
      if (!lines.length)
        throw new Error('No subtitle lines to search. Check the filters above the timeline.')
      const uses = await splitLines(lines, signal)
      const words = await newWords([...uses.values()], signal)
      const expressions = words.filter((w) => w.kind === 'expression')
      const inner = await wordsWithin(expressions, signal)
      // Only words not already met on their own. Expressions inside expressions are noise.
      const extra = [...inner].filter(([key]) => !uses.has(key)).map(([, use]) => use)
      if (extra.length)
        words.push(...(await newWords(extra, signal)).filter((w) => w.kind === 'word'))
      let kept = episode.expressions ? words : words.filter((w) => w.kind === 'word')
      const byHand = providerOf(episode) === 'chat'
      searched.value = { words: kept, lines }
      if (episode.aiCheck && !byHand && kept.length) {
        try {
          kept = await check(kept, signal)
        } catch (err) {
          if (signal.aborted) throw err
          unchecked = true
          warnings.value.push(`The words weren't checked: ${message(err)}`)
        }
      }
      let sentences: SentenceFinding[] = []
      if (episode.ai && !byHand) {
        try {
          sentences = await pickSentences(lines, signal)
        } catch (err) {
          if (signal.aborted) throw err
          // The words are still good without the AI's picks.
          warnings.value.push(`No AI picks: ${message(err)}`)
        }
      }
      signal.throwIfAborted()
      findings.value = inEpisodeOrder([...kept, ...sentences])
      selected.value = new Set(findings.value.filter((f) => !('flagged' in f)).map((f) => f.id))
      searchedWith.value = options
      searchedWithAi.value = helpOptions
      phase.value = 'ready'
      return true
    } catch (err) {
      phase.value = 'idle'
      if (!signal.aborted) error.value = message(err)
      return false
    }
  }

  function chatQuestion(): ChatQuestion {
    const { words, lines } = searched.value
    const help = chatHelp()
    return {
      words: help.words && words.length ? words.map(toCheck) : null,
      lines: help.lines ? lines.map((l) => l.text) : null,
      explainIn: source.translationLanguage || 'en',
    }
  }
  const chatReady = computed(() => {
    const help = chatHelp()
    const { words, lines } = searched.value
    if (phase.value !== 'ready' || outdated.value) return false
    return (help.words && words.length > 0) || (help.lines && lines.length > 0)
  })

  async function applyChatReply(reply: string): Promise<boolean> {
    if (!chatReady.value) return false
    controller = new AbortController()
    const { signal } = controller
    phase.value = 'searching'
    error.value = ''
    notice.value = ''
    step('Reading the reply')
    try {
      checkSetup()
      const question = chatQuestion()
      const { problems, picks } = parseChatReply(reply, question)
      if (question.words && rejectsMost(problems, question.words))
        throw new Error('The chat rejected most of the words, so its reply was ignored.')

      // Words that were added or corrected since the search are left alone.
      const words = findings.value.filter((f) => f.kind !== 'sentence')
      const current = problems.flatMap((problem) => {
        const id = searched.value.words[problem.index]?.id
        const index = words.findIndex((w) => w.id === id)
        return index === -1 ? [] : [{ ...problem, index }]
      })
      const checked = await applyProblems(words, current, signal)
      const listed = new Set(findings.value.map((f) => f.id))
      const sentences = (await newSentences(searched.value.lines, picks, signal)).filter(
        (s) => !listed.has(s.id),
      )
      signal.throwIfAborted()

      const ticked = new Set(selected.value)
      let [flagged, corrected] = [0, 0]
      checked.forEach((word, i) => {
        const before = words[i]!
        if (word === before) return
        const was = ticked.delete(before.id)
        if (word.flagged !== undefined) flagged++
        else {
          corrected++
          if (was) ticked.add(word.id)
        }
      })
      for (const sentence of sentences) ticked.add(sentence.id)
      const others = findings.value.filter((f) => f.kind === 'sentence')
      findings.value = inEpisodeOrder([...mergeWords(checked), ...others, ...sentences])
      selected.value = ticked
      warnings.value = []
      const changes = [
        ...(question.words
          ? [`flagged ${count(flagged, 'word')}`, `corrected ${count(corrected, 'reading')}`]
          : []),
        ...(question.lines ? [`added ${count(sentences.length, 'line')} to study`] : []),
      ]
      notice.value = `Reply applied: ${changes.join(', ')}.`
      return true
    } catch (err) {
      if (!signal.aborted) error.value = message(err)
      return false
    } finally {
      phase.value = 'ready'
    }
  }

  async function add(): Promise<void> {
    if (phase.value !== 'ready' || !selected.value.size) return
    if (deps.busy()) {
      error.value = 'Another change to Anki is still running. Try again in a moment.'
      return
    }
    controller = new AbortController()
    const { signal } = controller
    const { episode, anki } = deps.settings()
    const word = copyWordConfig(anki.word)
    const sentence = copySentenceConfig(anki.sentence)
    const destination = deck.value.trim()
    const scope = episode.newMeans === 'this-deck' ? destination : undefined
    const withMedia = episode.media
    const explanationField =
      episode.explanationField ||
      guessField(deps.fieldsFor(sentence.noteType), explanationFieldGuesses)
    const queue = findings.value.filter((f) => selected.value.has(f.id))
    const outcome: AddResult = {
      deck: destination,
      noteIds: [],
      duplicates: 0,
      failures: [],
      stopped: '',
    }
    error.value = ''
    result.value = null
    phase.value = 'adding'

    // Several words can come from one line: encode and upload its media once.
    const uploads = new Map<string, Promise<string>>()
    function media(type: 'audio' | 'thumbnail', first: EpisodeLine, last: EpisodeLine) {
      const end = last === first ? undefined : last.msg
      const key = `${type}|${first.msg.uid}|${end?.uid ?? ''}`
      const upload = async () => {
        // A change of file cancels the page's media requests, so give each a second try.
        const clip = await deps
          .loadMedia(first.msg, type, end)
          .catch(() => (signal.throwIfAborted(), deps.loadMedia(first.msg, type, end)))
        const stored = await deps.anki.storeMedia(
          `mpv_subtitleminer_${first.msg.id}_${crypto.randomUUID()}.${clip.extension}`,
          clip.data,
        )
        if (!stored) throw new Error('Anki returned no filename')
        return type === 'audio' ? `[sound:${stored}]` : `<img src="${stored}">`
      }
      let pending = uploads.get(key)
      if (!pending) {
        pending = upload()
        uploads.set(key, pending)
        pending.catch(() => uploads.delete(key))
      }
      return pending
    }
    async function cardMedia(
      first: EpisodeLine,
      last: EpisodeLine,
      fields: { audioField: string; imageField: string },
    ): Promise<CardMedia> {
      const [audio, image] = await Promise.all([
        withMedia && fields.audioField ? media('audio', first, last) : '',
        withMedia && fields.imageField ? media('thumbnail', first, last) : '',
      ])
      return { audio, image }
    }

    let templates: Record<string, string> = {}
    async function addWord(use: WordFinding) {
      const [rendered, clips] = await Promise.all([
        deps.yomitan.render(use, yomitanMarkers(templates, use), signal),
        cardMedia(use.line, use.line, word),
      ])
      const fields = wordCardFields(use, word, templates, rendered.markers, clips, source.title)
      for (const file of rendered.files) {
        const stored = await deps.anki.storeMedia(file.filename, file.data)
        // Anki renames a file whose name is taken by different contents.
        if (stored && stored !== file.filename)
          for (const [name, value] of Object.entries(fields))
            fields[name] = value.replaceAll(file.filename, stored)
      }
      signal.throwIfAborted()
      return deps.anki.addNote(destination, word.noteType, fields, word.tags, scope)
    }
    async function addSentence(pick: SentenceFinding) {
      const clips = await cardMedia(pick.line, pick.last, sentence)
      const fields = sentenceCardFields(pick, sentence, explanationField, clips, source.metadata)
      signal.throwIfAborted()
      return deps.anki.addNote(destination, sentence.noteType, fields, sentence.tags, scope)
    }

    const finished = new Set<string>()
    try {
      step('Preparing', 0, queue.length)
      if (queue.some((f) => f.kind !== 'sentence')) {
        // Versions of Yomitan without this request still render fields guessed by name.
        const configured = await deps.yomitan.cardFields(word.noteType, signal).catch((err) => {
          if (err instanceof YomitanUnavailable || signal.aborted) throw err
          return null
        })
        templates = fieldTemplates(deps.fieldsFor(word.noteType), configured)
      }
      await deps.anki.createDeck(destination)
      let failuresInARow = 0
      for (const [i, finding] of queue.entries()) {
        signal.throwIfAborted()
        step('Adding cards', i, queue.length)
        try {
          outcome.noteIds.push(
            await (finding.kind === 'sentence' ? addSentence(finding) : addWord(finding)),
          )
          finished.add(finding.id)
          failuresInARow = 0
        } catch (err) {
          if (signal.aborted || err instanceof AnkiUnavailable || err instanceof YomitanUnavailable)
            throw err
          if (/duplicate/i.test(message(err))) {
            outcome.duplicates++
            finished.add(finding.id)
            continue
          }
          outcome.failures.push({ label: labelOf(finding), reason: message(err) })
          if (++failuresInARow >= MAX_FAILURES_IN_A_ROW)
            throw new Error(`Stopped after several failures in a row: ${message(err)}`, {
              cause: err,
            })
        }
      }
    } catch (err) {
      outcome.stopped = signal.aborted ? 'Cancelled.' : message(err)
    } finally {
      // What's left stays listed, so it can be tried again.
      findings.value = findings.value.filter((f) => !finished.has(f.id))
      selected.value = new Set([...selected.value].filter((id) => !finished.has(id)))
      result.value = outcome
      phase.value = 'ready'
    }
  }

  async function searchAndAdd() {
    if (!(await search())) return
    if (chatReady.value) {
      warnings.value.push('Nothing was added yet, so you can ask your chat about the list first.')
      return
    }
    if (!unchecked) return add()
    warnings.value.push('Nothing was added, so you can review the words yourself.')
  }

  return {
    phase,
    progress,
    findings,
    selected,
    deck,
    error,
    warnings,
    result,
    outdated,
    resetDeck,
    reset,
    search,
    add,
    searchAndAdd,
    cancel: () => controller.abort(),
    chatReady,
    chatPrompt: () => chatPrompt(chatQuestion()),
    applyChatReply,
    notice,
  }
}
