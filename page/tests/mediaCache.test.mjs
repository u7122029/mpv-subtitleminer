import assert from 'node:assert/strict'
import test from 'node:test'
import { MediaCache } from '../src/utils/mediaCache.ts'
import { useMediaRequests } from '../src/composables/useMediaRequests.ts'

const clip = (size) => ({ data: new Blob([new Uint8Array(size)]) })

test('the least recently used media is evicted past the size budget', () => {
  const removed = []
  const cache = new MediaCache(10, (key) => removed.push(key))
  cache.set('a', clip(4))
  cache.set('b', clip(4))
  assert.ok(cache.get('a')) // a is now more recent than b
  cache.set('c', clip(4))
  assert.deepEqual(removed, ['b'])
  assert.equal(cache.totalBytes, 8)
  assert.equal(cache.get('b'), undefined)
})

test('an entry larger than the budget is kept alone until the next one', () => {
  const removed = []
  const cache = new MediaCache(10, (key) => removed.push(key))
  cache.set('small', clip(3))
  cache.set('huge', clip(50))
  assert.deepEqual(removed, ['small'])
  assert.equal(cache.size, 1)
  cache.set('next', clip(3))
  assert.deepEqual(removed, ['small', 'huge'])
})

test('replacing, deleting by line and clearing report each removal once', () => {
  const removed = []
  const cache = new MediaCache(100, (key) => removed.push(key))
  cache.set('audio|1-s-5|', clip(5))
  cache.set('audio|1-s-5|', clip(6))
  cache.set('thumb|1-s-5|7', clip(5))
  cache.set('thumb|1-s-50|', clip(5))
  assert.equal(cache.totalBytes, 16)
  cache.deleteWhere((key) => key.split('|')[1] === '1-s-5')
  assert.deepEqual(removed, ['audio|1-s-5|', 'audio|1-s-5|', 'thumb|1-s-5|7'])
  cache.clear()
  assert.equal(cache.size, 0)
  assert.equal(cache.totalBytes, 0)
})

test('a prefetch is quiet, cancellable, and kept once someone needs it', async () => {
  const sent = []
  const media = useMediaRequests((request) => !!sent.push(request))
  const payload = { request: 'audio', id: 1 }

  const prefetch = media.request('audio-1', 1, payload, 2, false, true)
  assert.equal(sent[0].priority, 'low')
  assert.deepEqual(Object.keys(media.loadingMedia), [])
  media.abandon('audio-1')
  await assert.rejects(prefetch, /no longer needed/)
  assert.deepEqual(sent[1], { request: 'cancel', cancel_id: sent[0].request_id })

  // Pressing Send while a prefetch runs reuses it, shows it loading, and keeps it.
  const second = media.request('audio-1', 1, payload, 2, false, true)
  const explicit = media.request('audio-1', 1, payload, 2)
  assert.equal(explicit, second)
  assert.equal(sent.length, 3)
  assert.ok(media.loadingMedia['audio-1'])
  media.abandon('audio-1')
  assert.equal(sent.length, 3)
  media.receive({ request_id: sent[2].request_id, data: btoa('clip') }, 1)
  assert.equal(await (await explicit).text(), 'clip')
  assert.deepEqual(Object.keys(media.loadingMedia), [])
})
