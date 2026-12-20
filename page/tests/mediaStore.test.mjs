import test from 'node:test'
import assert from 'node:assert/strict'
import { reactive } from 'vue'
import { useMediaStore } from '../src/composables/useMediaStore.ts'

const image = {
  image_config: {
    mpv: null,
    format: 'jpeg',
    quality: 5,
    is_animated: false,
    size: '',
    advanced_args: null,
  },
}
const audio = {
  offset_start: 0.25,
  offset_end: 0.25,
  audio_config: {
    format: 'mp3',
    quality: 128,
    filters: '',
    normalize: false,
    fade_in_ms: 5,
    fade_out_ms: 0,
    advanced_args: null,
  },
}

function line(id, port = 1) {
  return reactive({
    id,
    session: 's',
    uid: `${port}-s-${id}`,
    sourcePort: port,
    sub_start: id,
    sub_end: id + 1,
    subtitle: `line ${id}`,
    track: 'primary',
    time_pos: id,
    style: '',
    name: '',
  })
}

/** A store whose server answers each media request with `bytes` once `reply()` is called. */
function setup({ maxBytes = 1000, shown = () => true } = {}) {
  const sent = []
  const urls = new Set()
  const create = URL.createObjectURL
  const revoke = URL.revokeObjectURL
  URL.createObjectURL = (blob) => {
    const url = create(blob)
    urls.add(url)
    return url
  }
  URL.revokeObjectURL = (url) => {
    urls.delete(url)
    revoke(url)
  }
  test.after(() => {
    URL.createObjectURL = create
    URL.revokeObjectURL = revoke
  })
  const store = useMediaStore({ send: (q) => !!sent.push(q), isShown: shown, maxBytes })
  const reply = async (bytes = 100) => {
    for (const q of sent.splice(0)) {
      if (q.request_id === undefined) continue
      const frame = new Uint8Array(8 + bytes)
      new DataView(frame.buffer).setBigUint64(0, BigInt(q.request_id))
      await store.receiveBinary(new Blob([frame]), 1)
    }
  }
  return { store, sent, urls, reply }
}

test('thumbnails get one object URL, revoked with the line that owns it', async () => {
  const { store, urls, reply } = setup()
  const a = line(1)
  const b = line(2)
  const first = store.load({ type: 'thumbnail', line: a, params: image, frame: null })
  const shared = store.load({ type: 'thumbnail', line: a, params: image, frame: null })
  await reply()
  const media = await first
  assert.equal(await shared, media, 'consumers of one request share one result')
  assert.equal(a.thumbnail.data, media.data)
  assert.equal(media.data.type, 'image/jpeg')
  assert.equal(urls.size, 1)

  const clip = store.load({ type: 'audio', line: b, params: audio, frame: null })
  await reply()
  assert.equal((await clip).url, undefined, 'audio gets no URL until it plays')
  assert.equal(b.audio.extension, 'mp3')

  store.forgetLine(a.uid)
  assert.equal(urls.size, 0)
  assert.equal(a.thumbnail, undefined)
  assert.ok(b.audio)
  store.forgetPort(1)
  assert.equal(b.audio, undefined)
  assert.equal(store.cachedBytes, 0)
})

test('eviction and clearing revoke URLs; previews, ranges and stale replies are not kept', async () => {
  let shown = true
  const { store, urls, reply } = setup({ maxBytes: 250, shown: () => shown })
  const lines = [1, 2, 3].map((id) => line(id))
  for (const l of lines) {
    const loaded = store.load({ type: 'thumbnail', line: l, params: image, frame: null })
    await reply()
    await loaded
  }
  // 100 bytes each in a 250-byte budget: the oldest went.
  assert.equal(lines[0].thumbnail, undefined)
  assert.equal(urls.size, 2)

  const range = store.load({
    type: 'audio',
    line: lines[1],
    end: lines[2],
    params: audio,
    frame: null,
  })
  const preview = store.load({
    type: 'audio',
    line: lines[2],
    params: audio,
    frame: null,
    preview: true,
  })
  await reply(10)
  await Promise.all([range, preview])
  assert.equal(lines[1].audio, undefined)
  assert.equal(lines[2].audio, undefined)

  shown = false
  const gone = store.load({ type: 'thumbnail', line: lines[0], params: image, frame: null })
  await reply()
  assert.equal((await gone).url, undefined)
  assert.equal(lines[0].thumbnail, undefined)

  store.clear('settings changed')
  assert.equal(urls.size, 0)
  assert.ok(lines.every((l) => !l.thumbnail && !l.audio))
})

test('an abandoned prefetch cannot interrupt a send using the same clip', async () => {
  const { store, sent, reply } = setup()
  const l = line(4)
  const spec = { type: 'audio', line: l, params: audio, frame: null }
  const key = store.key(spec)
  const prefetch = store.load(spec, 'low')
  const send = store.load(spec, 'high')
  assert.deepEqual(
    sent.map((q) => [q.request, q.priority]),
    [
      ['audio', 'low'],
      ['prioritize', 'high'],
    ],
  )
  store.release(key)
  assert.ok(!sent.some((q) => q.request === 'cancel'))
  await reply()
  assert.equal(await send, await prefetch)
})

test('keys separate settings, ranges, frames and sessions', () => {
  const { store } = setup()
  const a = line(1)
  const spec = { type: 'thumbnail', line: a, params: image, frame: null }
  const keys = [
    store.key(spec),
    store.key({ ...spec, params: { image_config: { ...image.image_config, quality: 2 } } }),
    store.key({ ...spec, end: line(2) }),
    store.key({ ...spec, frame: 1.5 }),
    store.key({ ...spec, line: { ...a, uid: '1-other-1' } }),
    store.key({ ...spec, line: line(1, 2) }),
  ]
  assert.equal(new Set(keys).size, keys.length)
  assert.equal(store.key({ ...spec }), keys[0])
})
