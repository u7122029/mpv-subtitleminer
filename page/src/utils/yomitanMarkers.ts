/**
 * Suggested Yomitan field values ("markers") for common Anki field names, used by the
 * Yomitan setup guide in Settings → Word mining. Each suggestion also carries sample
 * HTML so the card preview looks realistic before any real card exists.
 */

export interface YomitanSuggestion {
  marker: string
  sample: string
}

const normalize = (name: string) => name.toLowerCase().replace(/[\s_-]/g, '')

const EXPRESSION: YomitanSuggestion = { marker: '{expression}', sample: '食べる' }
const READING: YomitanSuggestion = { marker: '{reading}', sample: 'たべる' }
const FURIGANA: YomitanSuggestion = { marker: '{furigana-plain}', sample: '食[た]べる' }
const SENTENCE_FURIGANA: YomitanSuggestion = {
  marker: '{sentence-furigana-plain}',
  sample: 'ご飯[はん]を<b>食[た]べ</b>たい',
}
const PITCH_GRAPHS: YomitanSuggestion = {
  marker: '{pitch-accent-graphs}',
  sample: 'た<span style="text-decoration: overline">べ</span>る [2]',
}
const PITCH_POSITIONS: YomitanSuggestion = { marker: '{pitch-accent-positions}', sample: '2' }
const PITCH_CATEGORIES: YomitanSuggestion = {
  marker: '{pitch-accent-categories}',
  sample: 'nakadaka',
}
const WORD_AUDIO: YomitanSuggestion = {
  marker: '{audio}',
  sample: '[sound:yomitan_example.mp3]',
}
const GLOSSARY: YomitanSuggestion = {
  marker: '{glossary}',
  sample: '<ol><li>to eat</li><li>to live on (e.g. a salary)</li></ol>',
}
const SENTENCE: YomitanSuggestion = {
  marker: '{cloze-prefix}<b>{cloze-body}</b>{cloze-suffix}',
  sample: 'ご飯を<b>食べ</b>たい',
}
const FREQUENCY: YomitanSuggestion = { marker: '{frequencies}', sample: 'JPDB: 1520' }
const CONJUGATION: YomitanSuggestion = { marker: '{conjugation}', sample: '-たい' }
const DICTIONARY: YomitanSuggestion = { marker: '{dictionary}', sample: 'JMdict' }

const EXACT: Record<string, YomitanSuggestion> = {
  expression: EXPRESSION,
  word: EXPRESSION,
  vocab: EXPRESSION,
  vocabulary: EXPRESSION,
  term: EXPRESSION,
  front: EXPRESSION,
  reading: READING,
  kana: READING,
  wordreading: READING,
  furigana: FURIGANA,
  furiganaplain: FURIGANA,
  wordfurigana: FURIGANA,
  audio: WORD_AUDIO,
  wordaudio: WORD_AUDIO,
  expressionaudio: WORD_AUDIO,
  vocabaudio: WORD_AUDIO,
  sound: WORD_AUDIO,
  glossary: GLOSSARY,
  definition: GLOSSARY,
  definitions: GLOSSARY,
  meaning: GLOSSARY,
  wordmeaning: GLOSSARY,
  sentence: SENTENCE,
  example: SENTENCE,
  conjugation: CONJUGATION,
  dictionary: DICTIONARY,
}

export function suggestYomitanMarker(fieldName: string): YomitanSuggestion | null {
  const name = normalize(fieldName)
  const exact = EXACT[name]
  if (exact) return exact
  if (name.includes('sentence') && name.includes('furigana')) return SENTENCE_FURIGANA
  if (name.includes('pitch')) {
    if (name.includes('position')) return PITCH_POSITIONS
    if (name.includes('categor')) return PITCH_CATEGORIES
    return PITCH_GRAPHS
  }
  if (name.includes('freq')) return FREQUENCY
  return null
}
