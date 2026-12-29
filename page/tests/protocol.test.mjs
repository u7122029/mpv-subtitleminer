// The page's side of protocol/messages.json; the server's tests check the same examples.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { useMediaRequests } from '../src/composables/useMediaRequests.ts'
import {
  parseAvailableTracks,
  parseLoadedTrack,
  parseSubtitleMessage,
} from '../src/utils/serverMessages.ts'

const fixtures = JSON.parse(
  readFileSync(new URL('../../protocol/messages.json', import.meta.url), 'utf8'),
)
const server = fixtures.server
const request = (name) => fixtures.requests.find((r) => r.name === name).message

/** Sends media requests until the next one would get `id`, so replies can use fixture ids. */
function mediaAt(id) {
  const sent = []
  const media = useMediaRequests((payload) => !!sent.push(payload))
  for (let i = 1; i < id; i++)
    media.request(`filler-${i}`, 1, { request: 'audio' }, 1).catch(() => {})
  media.cancel('filler')
  return { media, sent }
}

test('subtitle and history lines parse into timeline rows', () => {
  const line = parseSubtitleMessage(server.subtitle, 61778, 'session-1')
  assert.deepEqual(line, {
    id: 7,
    subtitle: 'こんにちは',
    track: 'primary',
    trackId: 3,
    time_pos: 7,
    sub_start: 7,
    sub_end: 8,
    style: 'Default',
    name: 'Alice',
    sourcePort: 61778,
    session: 'session-1',
    uid: '61778-session-1-7',
  })
  const rows = server.history.rows.map((row) => parseSubtitleMessage(row, 61778, 'session-1'))
  assert.deepEqual(rows, [line])
  assert.equal(parseSubtitleMessage({ ...server.subtitle, id: '7' }, 1, 's'), null)
})

test('selected tracks parse, and no track is null', () => {
  assert.deepEqual(parseLoadedTrack(server.tracks.primary), server.tracks.primary)
  assert.equal(parseLoadedTrack(server.tracks.secondary), null)
  assert.deepEqual(parseAvailableTracks(server.tracks.available), server.tracks.available)
  assert.equal(parseAvailableTracks(undefined), null)
})

test('media requests carry the envelope the server expects', async () => {
  const { media, sent } = mediaAt(1)
  const prefetch = request('audio prefetch')
  const { request_id: _id, binary: _binary, priority: _priority, ...payload } = prefetch
  const abandoned = media.request('prefetch', 1, payload, 1, false, 'low')
  assert.deepEqual(sent[0], { ...prefetch, request_id: sent[0].request_id })
  media.abandon('prefetch')
  await assert.rejects(abandoned, /no longer needed/)
  assert.deepEqual(sent[1], { request: 'cancel', cancel_id: sent[0].request_id })
  assert.deepEqual(Object.keys(sent[1]).sort(), Object.keys(request('cancel a prefetch')).sort())
})

test('a send joining a prefetch raises it the way the server expects', () => {
  const { media, sent } = mediaAt(request('raise a prefetch a send now needs').prioritize_id)
  void media.request('clip', 1, { request: 'audio', id: 7 }, 1, false, 'low').catch(() => {})
  void media.request('clip', 1, { request: 'audio', id: 7 }, 1, false, 'high').catch(() => {})
  assert.deepEqual(sent.at(-1), request('raise a prefetch a send now needs'))
  const { request_id: _id, ...send } = request('media for a card being sent')
  void media
    .request('send', 1, { ...send, binary: undefined, priority: undefined }, 1, false, 'high')
    .catch(() => {})
  assert.equal(sent.at(-1).priority, 'high')
  media.cancel('done')
})

test('a media error reaches the request with its id', async () => {
  const { media, sent } = mediaAt(server.media_error.request_id)
  const pending = media.request('thumb', 1, { request: 'thumbnail', id: 7 }, 1)
  assert.equal(sent.at(-1).request_id, server.media_error.request_id)
  media.receive(server.media_error, 1)
  await assert.rejects(pending, new RegExp(server.media_error.error))
})

test('a binary reply is the request id as 8 big-endian bytes, then the file', async () => {
  const { request_id } = request('screenshot of a range, as a binary frame')
  const { media, sent } = mediaAt(request_id)
  const pending = media.request('range', 1, { request: 'thumbnail', id: 7, end_id: 9 }, 1)
  assert.equal(sent.at(-1).request_id, request_id)
  const header = new ArrayBuffer(8)
  new DataView(header).setBigUint64(0, BigInt(request_id))
  await media.receiveBinary(new Blob([header, Uint8Array.from([255, 216, 255, 217])]), 1)
  assert.deepEqual(Array.from(await (await pending).bytes()), [255, 216, 255, 217])
})
