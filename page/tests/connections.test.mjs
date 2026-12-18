import assert from 'node:assert/strict'
import test from 'node:test'
import { ref } from 'vue'
import { useWebSocket } from '../src/composables/useWebSocket.ts'
import { invoke, getLastNote } from '../src/services/ankiConnect.ts'

test('a lost source retries while its sibling stays connected', (t) => {
  const sockets = []
  const timers = new Set()
  const original = globalThis.WebSocket
  globalThis.window = {
    setTimeout(callback) {
      timers.add(callback)
      return callback
    },
    clearTimeout(callback) {
      timers.delete(callback)
    },
  }
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url
      sockets.push(this)
    }
    close() {
      this.onclose?.()
    }
  }
  const ws = useWebSocket({ host: ref('127.0.0.1'), ports: ref([61777, 61778]) })
  t.after(() => {
    ws.disconnect()
    globalThis.WebSocket = original
    delete globalThis.window
  })
  ws.connect()
  sockets[0].onopen()
  ws.connect()
  sockets[1].onopen()
  sockets[0].close()
  assert.deepEqual(ws.connectedPorts.value, [61778])
  const retry = () => {
    const [callback] = timers
    timers.delete(callback)
    callback()
  }
  retry()
  assert.equal(sockets[2].url, sockets[0].url)
  sockets[2].close()
  retry()
  retry()
  sockets[3].onopen()
  assert.deepEqual(ws.connectedPorts.value, [61777, 61778])
  ws.disconnect()
  assert.equal(timers.size, 0)
})

function stallResponse(t) {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  let requests = 0
  globalThis.fetch = async (_, { signal }) => {
    requests++
    return {
      ok: true,
      json: () =>
        new Promise((_, reject) => {
          if (signal.aborted) reject(signal.reason)
          else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        }),
    }
  }
  return () => requests
}

test('superseded preview cancels the pending body read', async (t) => {
  const count = stallResponse(t)
  const controller = new AbortController()
  const lookup = getLastNote('model', 'deck', controller.signal)
  await Promise.resolve()
  controller.abort()
  await assert.rejects(lookup, /abort/i)
  assert.equal(count(), 1)
})

test('a timed out write reports uncertainty and is never retried', async (t) => {
  const count = stallResponse(t)
  const original = globalThis.setTimeout
  globalThis.setTimeout = (callback) => original(callback, 0)
  t.after(() => {
    globalThis.setTimeout = original
  })
  await assert.rejects(invoke('updateNoteFields'), /Check Anki before retrying/)
  assert.equal(count(), 1)
})
