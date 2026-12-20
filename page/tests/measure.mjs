// Manual measurements for media and timeline changes (not a pass/fail test). Run after
// building the page: `node page/tests/measure.mjs`. A simulated server sends a full
// timeline window of lines and answers media requests after a short delay, so the numbers
// are the page's own costs. Set CHROME_PATH as for browser.mjs.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'

function measure() {
  const report = window.fetch.bind(window)
  const finish = (result) => report('/result', { method: 'POST', body: JSON.stringify(result) })
  const LINES = 200
  const ENCODE_MS = 20
  const FRAME_BYTES = 40_000
  const sent = []
  let liveUrls = 0
  const createUrl = URL.createObjectURL.bind(URL)
  const revokeUrl = URL.revokeObjectURL.bind(URL)
  URL.createObjectURL = (blob) => {
    liveUrls++
    return createUrl(blob)
  }
  URL.revokeObjectURL = (url) => {
    liveUrls--
    revokeUrl(url)
  }
  localStorage.setItem(
    'mpv_subtitle_tool_settings',
    JSON.stringify({
      anki: { sentence: { deck: 'Test', noteType: 'Sentence', audioField: 'A', imageField: 'I' } },
      connection: { checkForUpdates: false, ports: [61777] },
    }),
  )
  window.fetch = async () => Response.json({ result: [], error: null })
  window.WebSocket = class {
    static OPEN = 1
    readyState = 1
    constructor() {
      setTimeout(() => {
        this.onopen()
        this.emit({ type: 'server_info', session_id: 'measure' })
        this.emit({ type: 'media_changed', path: 'film.mkv' })
        this.emit({ type: 'playback', time: 0, paused: true, speed: 1 })
        for (let id = 1; id <= LINES; id++)
          this.emit({
            type: 'subtitle',
            id,
            track: 'primary',
            subtitle: `Line ${id} with enough text to wrap like a real subtitle would`,
            sub_start: id * 3,
            sub_end: id * 3 + 2,
          })
      }, 30)
    }
    emit(obj) {
      this.onmessage({ data: JSON.stringify(obj) })
    }
    send(raw) {
      const q = JSON.parse(raw)
      sent.push(q)
      if (q.request_id === undefined) return
      setTimeout(() => {
        const frame = new Uint8Array(8 + FRAME_BYTES)
        new DataView(frame.buffer).setBigUint64(0, BigInt(q.request_id))
        this.onmessage({ data: new Blob([frame]) })
      }, ENCODE_MS)
    }
    close() {}
  }

  const $ = (selector) => document.querySelector(selector)
  const all = (selector) => [...document.querySelectorAll(selector)]
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
  async function until(condition, what) {
    for (let i = 0; i < 400; i++) {
      if (condition()) return
      await wait(5)
    }
    throw Error('timed out waiting for ' + what)
  }
  async function heap() {
    for (let i = 0; i < 3; i++) {
      window.gc()
      await wait(50)
    }
    return performance.memory.usedJSHeapSize
  }
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const p95 = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.95)]
  const rows = () => all('.tl-block')

  let stage = 'loading'
  setInterval(() => report('/stage', { method: 'POST', body: stage }), 2000)
  async function run() {
    stage = 'timeline'
    await until(() => rows().length >= LINES, 'the timeline')
    stage = 'scrolling'
    await wait(300)
    const result = { lines: rows().length }

    // Scrolling the full window.
    const body = $('.tl-body')
    const deltas = []
    let last = await frame()
    for (let i = 0; i <= 120; i++) {
      body.scrollTop = ((body.scrollHeight - body.clientHeight) * i) / 120
      const now = await frame()
      deltas.push(now - last)
      last = now
    }
    result.scrollFrameMs = { median: +median(deltas).toFixed(1), p95: +p95(deltas).toFixed(1) }
    body.scrollTop = 0

    stage = 'previews'
    // Time from clicking a line's screenshot button to its preview showing.
    result.heapStartMb = +((await heap()) / 1e6).toFixed(2)
    const previews = []
    for (let i = 0; i < 20; i++) {
      const button = rows()[i * 5].querySelector('[title="Screenshot (hover to preview)"]')
      button.scrollIntoView({ block: 'center' })
      const start = performance.now()
      button.click()
      await until(() => $('img[alt="Screenshot preview"]')?.src, 'a preview')
      previews.push(performance.now() - start)
      button.dispatchEvent(new MouseEvent('mouseleave'))
      await until(() => !$('img[alt="Screenshot preview"]'), 'the preview to close')
    }
    result.previewMs = { median: +median(previews).toFixed(1), p95: +p95(previews).toFixed(1) }

    stage = 'selection'
    // Repeated selection changes while paused: each settles long enough to prefetch.
    const before = sent.length
    for (let i = 0; i < 40; i++) {
      const row = rows()[100 + (i % 50)]
      row.click()
      await wait(650)
      row.click()
    }
    await wait(1000)
    const churn = sent.slice(before)
    result.selectionChanges = 80
    result.mediaRequests = churn.filter((q) => q.request_id !== undefined).length
    result.cancels = churn.filter((q) => q.request === 'cancel').length
    result.heapEndMb = +((await heap()) / 1e6).toFixed(2)
    result.liveObjectUrls = liveUrls
    return result
  }
  window.addEventListener('load', () =>
    run()
      .then(finish)
      .catch((err) => finish({ error: String(err) })),
  )
}

const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8').replace(
  '<head>',
  () => '<head><script>(' + measure.toString() + ')()</script>',
)
let done
const outcome = new Promise((resolve) => (done = resolve))
const server = createServer((req, res) => {
  if (req.url === '/stage') {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      res.end()
      if (process.env.MEASURE_DEBUG) console.error('stage:', body)
    })
  } else if (req.url === '/result') {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      res.end()
      done(body)
    })
  } else {
    res.setHeader('Content-Type', 'text/html')
    res.end(html)
  }
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const profile = mkdtempSync(join(tmpdir(), 'subminer-measure-'))
const browser = spawn(
  process.env.CHROME_PATH ||
    (process.platform === 'win32'
      ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
      : 'google-chrome'),
  [
    '--headless',
    '--no-first-run',
    '--disable-background-networking',
    '--disable-gpu',
    '--window-size=1280,900',
    '--js-flags=--expose-gc',
    '--enable-precise-memory-info',
    '--user-data-dir=' + profile,
    'http://127.0.0.1:' + server.address().port + '/',
  ],
  { windowsHide: true, stdio: 'ignore' },
)
browser.once('error', (err) => done(JSON.stringify({ error: String(err) })))
const timer = setTimeout(() => done(JSON.stringify({ error: 'browser timed out' })), 90000)
try {
  console.log(JSON.parse(await outcome))
} finally {
  clearTimeout(timer)
  browser.kill()
  server.closeAllConnections()
  server.close()
}
