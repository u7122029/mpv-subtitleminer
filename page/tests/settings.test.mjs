import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultSettings, parseSettings } from '../src/services/settings.ts'
import { guessField, guessWordFields, parsePorts, parseTags } from '../src/utils/fieldMapping.ts'
import { applyCleanRegex, titleFromMediaPath } from '../src/utils/text.ts'

test('settings from before the word/sentence split are migrated', () => {
  const { settings, guessExtraExamplesField } = parseSettings(
    JSON.stringify({
      anki: { noteType: 'Old', sentenceField: 'S' },
      display: { timelineZoom: 120 },
    }),
  )
  assert.equal(settings.anki.word.noteType, 'Old')
  assert.equal(settings.anki.word.sentenceField, 'S')
  assert.equal(settings.anki.word.maxCardAgeMinutes, 5)
  assert.equal(settings.display.timelineZoom, 120)
  assert.equal(settings.display.subtitleFontSize, 110)
  assert.equal(guessExtraExamplesField, false)
  assert.equal(
    parseSettings(JSON.stringify({ anki: { word: { noteType: 'W' } } })).guessExtraExamplesField,
    true,
  )
})

test('loaded settings never share objects with the defaults', () => {
  const { settings } = parseSettings(null)
  settings.display.primaryColumnFraction = 0.7
  settings.connection.ports.push(1)
  assert.equal(defaultSettings.display.primaryColumnFraction, 0.5)
  assert.equal(defaultSettings.connection.ports.length, 5)
})

test('field guesses ignore case, spaces and separators', () => {
  assert.equal(
    guessField(['sentence_audio', 'Audio'], ['SentenceAudio', 'Audio']),
    'sentence_audio',
  )
  assert.equal(guessField(['Front'], ['Back']), '')
  const guessed = guessWordFields(['Expression', 'Sentence', 'Picture', 'More Examples'])
  assert.equal(guessed.frontField, 'Expression')
  assert.equal(guessed.extraExamplesField, 'More Examples')
  assert.equal(guessed.audioField, '')
  assert.deepEqual(parseTags('  a  b\tc '), ['a', 'b', 'c'])
  assert.deepEqual(parsePorts('61777, 0 abc 70000 61778'), [61777, 61778])
})

test('text clean-up tolerates invalid patterns', () => {
  const display = { ...defaultSettings.display }
  assert.equal(titleFromMediaPath('C:\\Videos\\[Group] Show S01E02 [1080p].mkv', display), 'Show')
  assert.equal(titleFromMediaPath('/a/b.c.mp4', { ...display, mediaFilenameRegex: '(' }), 'b.c')
  assert.equal(applyCleanRegex('Hi (aside)', '\\(.*?\\)', true), 'Hi')
  assert.equal(applyCleanRegex('Hi (aside)', '(', true), 'Hi (aside)')
  assert.equal(applyCleanRegex('Hi (aside)', '\\(.*?\\)', false), 'Hi (aside)')
})
