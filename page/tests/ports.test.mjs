import assert from 'node:assert/strict'
import test from 'node:test'
import { connectionPorts, pickActivePort, servingPort } from '../src/utils/ports.ts'

const DEFAULT_PORTS = [61777, 61778, 61779, 61780, 61781]
const servedFrom = (port) => ({ protocol: 'http:', hostname: '127.0.0.1', port: String(port) })

test('the serving port is connected to first, even outside the configured list', () => {
  assert.deepEqual(
    connectionPorts(DEFAULT_PORTS, servingPort(servedFrom(61778), '127.0.0.1')),
    [61778, 61777, 61779, 61780, 61781],
  )
  assert.deepEqual(
    connectionPorts(DEFAULT_PORTS, servingPort(servedFrom(62000), '127.0.0.1')),
    [62000, ...DEFAULT_PORTS],
  )
  assert.equal(servingPort(servedFrom(62000), 'localhost'), 62000)
})

test('explicit connection settings are kept when the page has no local server', () => {
  // Opened from disk, or the settings point at another computer.
  assert.equal(servingPort({ protocol: 'file:', hostname: '', port: '' }, '127.0.0.1'), null)
  assert.equal(servingPort(servedFrom(61778), '192.168.1.20'), null)
  assert.deepEqual(connectionPorts([5000, 5001], null), [5000, 5001])
})

// Each window sends play/pause (and seeks) to its active port. Simulate the connected
// ports changing as servers come up, and check where the controls go.
function windowFor(serving) {
  let active
  let pinned = false
  return {
    connected(ports) {
      if (active === undefined || !ports.includes(active)) pinned = false
      active = pickActivePort(ports, active, serving, pinned)
      return active
    },
    pick(port) {
      active = port
      pinned = true
    },
    get pauseGoesTo() {
      return active
    },
  }
}

test('each window controls the mpv that served it, including during startup', () => {
  // Window opened from 61778 (Ctrl+o in the second mpv); 61777 connects first.
  const second = windowFor(61778)
  assert.equal(second.connected([61777]), 61777)
  assert.equal(second.connected([61777, 61778]), 61778)
  assert.equal(second.pauseGoesTo, 61778)

  // Window opened from 61777 never switches to 61778 when it connects.
  const first = windowFor(61777)
  first.connected([61777])
  assert.equal(first.connected([61777, 61778]), 61777)

  // Opened from a custom port outside the list.
  const custom = windowFor(62000)
  custom.connected([61777])
  assert.equal(custom.connected([61777, 62000]), 62000)
})

test("the page's server reconnecting takes the controls back unless the user picked one", () => {
  const page = windowFor(61778)
  page.connected([61777, 61778])
  // The page's server restarts after an update: controls fall back, then return.
  assert.equal(page.connected([61777]), 61777)
  assert.equal(page.connected([61777, 61778]), 61778)

  // The user picks the other instance from the menu: it keeps the controls...
  page.pick(61777)
  page.connected([61777])
  assert.equal(page.connected([61777, 61778]), 61777)
  // ...until it disconnects.
  assert.equal(page.connected([61778]), 61778)
  assert.equal(page.connected([61777, 61778]), 61778)
})

test('without a serving port the first connected instance is used and kept', () => {
  const disk = windowFor(null)
  assert.equal(disk.connected([61779]), 61779)
  assert.equal(disk.connected([61777, 61779]), 61779)
  assert.equal(disk.connected([61777]), 61777)
  assert.equal(disk.connected([]), undefined)
})
