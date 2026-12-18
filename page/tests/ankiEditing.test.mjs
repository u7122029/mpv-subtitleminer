import assert from 'node:assert/strict'
import test from 'node:test'
import { reactive, ref } from 'vue'
import {
  readExamples,
  appendExample,
  overwriteExample,
  deleteExample,
  alignmentIssue,
} from '../src/utils/cardExamples.ts'
import { preserveHtmlTags } from '../src/utils/htmlUtils.ts'
import { useTargetSearch } from '../src/composables/useTargetSearch.ts'

const names = {
  sentenceField: 'S',
  secondaryField: 'T',
  audioField: 'A',
  imageField: 'I',
  extraExamplesField: '',
}
const example = {
  sentence: 'B',
  translation: 'B translated',
  audio: '[sound:b.mp3]',
  image: '<img src="b.jpg">',
}
const blank = { sentence: 'C', translation: '', audio: '', image: '' }
test('missing media and translations stay aligned through edits', () => {
  const fields = { S: 'A' }
  const get = (f) => fields[f] ?? ''
  const apply = (changes) => Object.assign(fields, changes)
  apply(appendExample(get, names, example))
  apply(appendExample(get, names, blank))
  assert.equal(fields.T, '&nbsp;<br>B translated<br>&nbsp;')
  assert.deepEqual(
    readExamples(get, names).map((e) => e.audio),
    [[], [example.audio], []],
  )
  apply(overwriteExample(get, names, 2, { ...blank, audio: '[sound:c.mp3]' }))
  apply(deleteExample(get, names, 0))
  assert.deepEqual(readExamples(get, names), [
    {
      sentence: 'B',
      translation: example.translation,
      audio: [example.audio],
      images: [example.image],
    },
    { sentence: 'C', translation: '', audio: ['[sound:c.mp3]'], images: [] },
  ])
  apply(deleteExample(get, names, 0))
  assert.deepEqual(fields, { S: 'C', T: '', A: '[sound:c.mp3]', I: '' })
})
test('legacy mismatches block writes without guessing media ownership', () => {
  const fields = { S: 'A<br>B', T: example.translation, A: example.audio }
  const get = (f) => fields[f] ?? ''
  assert.match(alignmentIssue(get, names), /1 of 2/)
  assert.deepEqual(readExamples(get, names), [])
  for (const edit of [
    () => deleteExample(get, names, 0),
    () => overwriteExample(get, names, 0, blank),
    () => appendExample(get, names, blank),
  ])
    assert.throws(edit, /blank lines/)
  fields.T = '<br>B translated'
  fields.A = '[sound:a.mp3] [sound:b.mp3]'
  assert.equal(alignmentIssue(get, names), '')
  assert.equal(deleteExample(get, names, 0).A, example.audio)
})
test('extra blocks keep their own media without changing main fields', () => {
  const extra = appendExample(() => '', { ...names, extraExamplesField: 'More' }, example)
  assert.deepEqual(Object.keys(extra), ['More'])
  assert.match(extra.More, /<audio .*src="b.mp3"/)
})
test('highlight matches once per occurrence without touching attributes', () => {
  assert.equal(preserveHtmlTags('<b>go</b> <b>go</b>', 'go go'), '<b>go</b> <b>go</b>')
  assert.equal(preserveHtmlTags('<b>go</b><b>go</b>', 'go'), '<b>go</b>')
  assert.equal(
    preserveHtmlTags('<span title="go">red</span><i>go</i>', 'red go'),
    '<span title="go">red</span> <i>go</i>',
  )
  assert.equal(preserveHtmlTags('<b>go</b><i>gone</i>', 'gone gone'), '<b>go</b>ne <i>gone</i>')
})
test('typing, deck changes and closing invalidate earlier searches immediately', async () => {
  const open = ref(false),
    query = ref(''),
    scope = reactive({ deck: 'D', noteType: 'Word' })
  const pending = []
  const { results, loading } = useTargetSearch(
    open,
    query,
    scope,
    () => new Promise((resolve) => pending.push(resolve)),
  )
  open.value = true
  pending.shift()([{ noteId: 1 }])
  await Promise.resolve()
  assert.equal(results.value[0].noteId, 1)
  query.value = 'new'
  assert.deepEqual(results.value, [])
  assert.equal(loading.value, true)
  await new Promise((resolve) => setTimeout(resolve, 270))
  scope.deck = 'D2'
  pending.shift()([{ noteId: 2 }])
  await Promise.resolve()
  assert.deepEqual(results.value, [])
  open.value = false
  open.value = true
  scope.noteType = 'Sentence'
  pending.shift()([{ noteId: 3 }])
  await Promise.resolve()
  assert.deepEqual(results.value, [])
  open.value = false
  assert.equal(loading.value, false)
})
