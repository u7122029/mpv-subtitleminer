import assert from 'node:assert/strict'
import test from 'node:test'
import { useMediaRequests } from '../src/composables/useMediaRequests.ts'

function frame(id, bytes) {
  const header = new ArrayBuffer(8)
  new DataView(header).setBigUint64(0, BigInt(id))
  return new Blob([header, Uint8Array.from(bytes)])
}

test('binary media is matched by port and ID, even out of order', async () => {
  const sent = []
  const media = useMediaRequests((payload) => !!sent.push(payload))
  const still = media.request('still', 2, { request: 'thumbnail', id: 1 }, 1)
  const audio = media.request('audio', 2, { request: 'audio_range', start_id: 1, end_id: 2 }, 2)
  assert.ok(sent.every((request) => request.binary))
  const id = sent[0].request_id
  await media.receiveBinary(frame(id, [99]), 3)
  await media.receiveBinary(frame(sent[1].request_id, [1, 2, 255]), 2)
  assert.deepEqual(Array.from(await (await audio).bytes()), [1, 2, 255])
  assert.deepEqual(Object.keys(media.loadingMedia), ['still'])
  await media.receiveBinary(frame(id, [0, 128, 255]), 2)
  assert.deepEqual(Array.from(await (await still).bytes()), [0, 128, 255])
})

test('late, truncated and empty frames cannot satisfy other requests', async () => {
  const media = useMediaRequests(() => true)
  const first = media.request('thumb', 1, { request: 'thumbnail', id: 1 }, 1)
  media.cancel('cancelled')
  await assert.rejects(first, /cancelled/)
  const second = media.request('thumb', 1, { request: 'thumbnail', id: 1 }, 1)
  await media.receiveBinary(frame(1, [1]), 1)
  await media.receiveBinary(new Blob(['short']), 1)
  assert.equal(media.loadingMedia.thumb, 2)
  await media.receiveBinary(frame(2, []), 1)
  await assert.rejects(second, /empty media/)
  assert.deepEqual(Object.keys(media.loadingMedia), [])
})

test('a range and a preview sharing the first line complete independently', async () => {
  const sent = []
  const media = useMediaRequests((request) => !!sent.push(request))
  const request = { request: 'thumbnail', id: 1 }
  const preview = media.request('thumb-2-1', 2, request, 2)
  const range = media.request('thumb-2-1-3', 2, { ...request, end_id: 3 }, 12)
  assert.equal(media.request('thumb-2-1', 2, request, 2), preview)
  assert.equal(sent.length, 2)
  media.receive({ ...sent[1], data: btoa('wrong connection') }, 3)
  media.receive({ ...sent[1], data: btoa('range') }, 2)
  assert.equal(await (await range).text(), 'range')
  assert.deepEqual(Object.keys(media.loadingMedia), ['thumb-2-1'])
  media.receive({ ...sent[0], data: btoa('single') }, 2)
  assert.equal(await (await preview).text(), 'single')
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
