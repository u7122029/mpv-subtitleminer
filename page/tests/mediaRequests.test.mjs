import assert from 'node:assert/strict'
import test from 'node:test'
import { useMediaRequests } from '../src/composables/useMediaRequests.ts'

test('a range and a preview sharing the first line complete independently', async () => {
  const sent = []
  const media = useMediaRequests((request) => !!sent.push(request))
  const request = { request: 'thumbnail', id: 1 }
  const preview = media.request('thumb-2-1', 2, request, 2)
  const range = media.request('thumb-2-1-3', 2, { ...request, end_id: 3 }, 12)
  assert.equal(media.request('thumb-2-1', 2, request, 2), preview)
  assert.equal(sent.length, 2)
  media.receive({ ...sent[1], data: 'wrong connection' }, 3)
  media.receive({ ...sent[1], data: 'range' }, 2)
  assert.equal(await range, 'range')
  assert.deepEqual(Object.keys(media.loadingMedia), ['thumb-2-1'])
  media.receive({ ...sent[0], data: 'single' }, 2)
  assert.equal(await preview, 'single')
  assert.deepEqual(Object.keys(media.loadingMedia), [])
})

test('failures, timeouts and disconnects release keys and late replies are ignored', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sent = []
  const media = useMediaRequests((request) => !!sent.push(request))
  const audio = () => media.request('audio-1-2', 1, { request: 'audio', id: 2 }, 1)
  const failed = audio()
  media.receive({ ...sent[0], data: null, error: 'encoder failed' }, 1)
  await assert.rejects(failed, /Audio failed: encoder failed/)
  const timed = audio()
  t.mock.timers.tick(15000)
  assert.ok(media.loadingMedia['audio-1-2'])
  t.mock.timers.tick(220000)
  await assert.rejects(timed, /timed out/)
  const retried = audio()
  media.receive({ ...sent[1], data: 'late' }, 1)
  media.cancel('disconnected', 1)
  await assert.rejects(retried, /disconnected/)
  assert.deepEqual(Object.keys(media.loadingMedia), [])
})
