import test from 'node:test'
import assert from 'node:assert/strict'
import { useMining } from '../src/composables/useMining.ts'
import { appendExample, overwriteExample, deleteExample } from '../src/utils/cardExamples.ts'

function fixture() {
  const fields = {
    S: { value: 'sentence' },
    T: { value: 'translation' },
    A: { value: '[sound:a.mp3]' },
    I: { value: '' },
    More: { value: '' },
    Other: { value: '' },
  }
  const note = { noteId: 1, modelName: 'test', fields }
  const errors = [],
    writes = [],
    clears = []
  const api = {
    getNote: async () => note,
    updateNoteFields: async (id, values) => {
      assert.equal(id, 1)
      writes.push(values)
      for (const [key, value] of Object.entries(values)) fields[key].value = value
    },
  }
  const flow = useMining(
    api,
    { success() {}, error: (message) => errors.push(message) },
    {
      busy: () => false,
      selection: () => [
        [
          { id: 1, sub_end: 9 },
          { id: 2, sub_end: 4 },
        ],
        [],
      ],
      generation: () => 0,
      clear: () => clears.push(1),
      restored() {},
      browse() {},
    },
  )
  return { flow, note, fields, api, errors, writes, clears }
}

test('undo restores the exact original extra-example HTML', async () => {
  const { flow, note, fields } = fixture()
  const original = '<div class="ex"><b>句</b><audio src="clip.mp3"></audio></div>'
  fields.More.value = original
  const change = await flow.writeFields(note, { More: '' }, 'delete')
  await flow.undo(change.id)
  assert.equal(fields.More.value, original)
})

test('undo append, overwrite and delete in aligned fields', async () => {
  const { flow, note, fields } = fixture()
  const original = structuredClone(fields)
  const config = {
    sentenceField: 'S',
    secondaryField: 'T',
    audioField: 'A',
    imageField: 'I',
    extraExamplesField: '',
  }
  const get = (k) => fields[k].value
  const example = {
    sentence: 'two',
    translation: 'second',
    audio: '[sound:b.mp3]',
    image: '<img src="x.jpg">',
  }
  await flow.writeFields(note, appendExample(get, config, example), 'append')
  const appended = structuredClone(fields)
  await flow.writeFields(
    note,
    overwriteExample(get, config, 1, { ...example, sentence: 'three' }),
    'overwrite',
  )
  const replaced = structuredClone(fields)
  await flow.writeFields(note, deleteExample(get, config, 0), 'delete')
  for (const expected of [replaced, appended, original]) {
    await flow.undo(flow.recent.value[0].id)
    assert.deepEqual(fields, expected)
  }
  assert.equal(flow.recent.value.length, 0)
})
test('undo rejects conflicts and preserves unrelated edits', async () => {
  const { flow, note, fields, writes, errors } = fixture()
  const change = await flow.writeFields(note, { S: 'new', T: 'translation' }, 'fill')
  fields.S.value = 'external'
  await flow.undo(change.id)
  assert.match(errors[0], /Cannot undo/)
  assert.equal(writes.length, 1)
  fields.S.value = 'new'
  fields.T.value = 'other edit'
  await Promise.all([flow.undo(change.id), flow.undo(change.id)])
  assert.equal(writes.length, 2)
  assert.deepEqual(writes[1], { S: 'sentence' })
  assert.equal(fields.T.value, 'other edit')
})

test('history is bounded and skips failed writes', async () => {
  const { flow, note, api } = fixture()
  for (let i = 0; i < 12; i++) await flow.writeFields(note, { S: String(i) }, String(i))
  api.updateNoteFields = async () => {
    throw Error('offline')
  }
  await assert.rejects(flow.writeFields(note, { S: 'x' }, 'failed'), /offline/)
  assert.equal(flow.recent.value.length, 10)
  assert.equal(flow.recent.value[0].label, '11')
})

test('shortcut and page share one lock and shortcut leaves selection alone', async () => {
  const { flow, clears } = fixture()
  const shortcut = flow.runCardFlow(
    'failed',
    () => 'ok',
    async ({ mediaId }) => {
      assert.equal(mediaId, 3)
      return 10
    },
    [[{ id: 3, sub_end: 10 }], []],
  )
  assert.equal(
    await flow.runCardFlow(
      'failed',
      () => '',
      async () => 99,
    ),
    'Anki is busy',
  )
  assert.equal(await shortcut, 'ok')
  assert.deepEqual(clears, [])
  await flow.runCardFlow(
    'failed',
    () => '',
    async ({ last }) => {
      assert.equal(last.id, 1)
      return 1
    },
  )
  assert.equal(clears.length, 1)
})

test('a selection made while a card is being written survives its completion', async () => {
  const { flow, clears } = fixture()
  let generation = 0
  const changing = useMining(
    { getNote: async () => null, updateNoteFields: async () => {} },
    { success() {}, error() {} },
    {
      busy: () => false,
      selection: () => [[{ id: 1, sub_end: 2 }], []],
      generation: () => generation,
      clear: () => clears.push('cleared'),
      restored() {},
      browse() {},
    },
  )
  await changing.runCardFlow(
    'failed',
    () => 'ok',
    async () => {
      generation++ // the user picked new lines meanwhile
      return 5
    },
  )
  assert.deepEqual(clears, [])
  assert.equal(flow.sendingToAnki.value, false)
})
