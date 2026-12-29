// Run after building the page. An isolated browser profile keeps IndexedDB across reloads.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'

function exercise() {
  const report = window.fetch.bind(window)
  const finish = (message) => report('/result', { method: 'POST', body: message })
  const phase = Number(sessionStorage.phase || 0)
  let disconnected = false,
    loseReply = false
  const calls = [],
    styles = [],
    requests = []
  const note = {
    noteId: Date.now(),
    modelName: 'Word',
    fields: {
      S: { value: 'Original' },
      More: { value: '<div class="ex"><div class="ex-sentence"><b>Al</b>ready</div></div>' },
      A: { value: '' },
    },
  }
  localStorage.setItem(
    'mpv_subtitle_tool_settings',
    JSON.stringify({
      anki: {
        word: { noteType: 'Word', sentenceField: 'S', extraExamplesField: 'More', audioField: 'A' },
        sentence: { deck: 'Test', noteType: 'Sentence', primaryField: 'S', audioField: 'A' },
      },
      connection: { checkForUpdates: false, ports: [61777] },
      media: { audioNormalize: true, fadeOutMs: 125 },
      cardStyle: { accent: '#112233', fontSize: 24, showExamples: false },
    }),
  )
  window.fetch = async (_, options) => {
    if (disconnected) throw TypeError('offline')
    const { action, params } = JSON.parse(options.body)
    calls.push(action)
    if (action === 'storeMediaFile' && params.data !== 'YQ==') throw Error('missing saved audio')
    if (action === 'createModel') styles.push(params.css)
    if (action === 'updateNoteFields')
      for (const [key, value] of Object.entries(params.note.fields)) note.fields[key].value = value
    if (action === 'addNote' && loseReply) throw TypeError('lost reply')
    return Response.json({
      result:
        {
          version: 6,
          findNotes: params?.query?.includes('note:Word') ? [note.noteId] : [],
          notesInfo: [note],
          storeMediaFile: params?.filename,
          addNote: 45,
        }[action] ?? [],
      error: null,
    })
  }
  window.WebSocket = class {
    static OPEN = 1
    readyState = 1
    constructor() {
      setTimeout(() => {
        this.onopen()
        this.emit({ type: 'server_info', session_id: 'test', restart_mpv: true })
        this.emit({ type: 'media_changed', path: 'test.mkv' })
        for (const [id, subtitle] of ['Already', 'New', 'Third'].entries())
          this.emit({
            type: 'subtitle',
            id: id + 1,
            track: 'primary',
            subtitle,
            sub_start: id + 1,
            sub_end: id + 2,
          })
      }, 30)
    }
    emit(obj) {
      this.onmessage({ data: JSON.stringify(obj) })
    }
    send(raw) {
      const q = JSON.parse(raw)
      if (q.request === 'audio') {
        requests.push(q)
        setTimeout(() => this.emit({ type: 'audio', request_id: q.request_id, data: 'YQ==' }), 10)
      }
    }
    close() {}
  }
  const $ = (selector) => document.querySelector(selector)
  const all = (selector) => [...document.querySelectorAll(selector)]
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  async function until(condition, message) {
    for (let i = 0; i < 120; i++) {
      if (condition()) return
      await wait(35)
    }
    throw Error(message + ' ' + document.body.innerText.slice(-400) + ' ' + calls.slice(-12))
  }
  async function run() {
    const rows = () => all('.tl-block')
    await until(() => rows()[0]?.querySelector('strong'), 'existing example')
    if (phase === 0) {
      rows()[1].click()
      await until(() => !$('.send-btn').disabled, 'target')
      disconnected = true
      $('.create-btn').click()
      await until(() => document.body.innerText.includes('1 pending'), 'queue')
      if (!requests[0]?.audio_config.normalize || requests[0].audio_config.fade_out_ms !== 125)
        throw Error('audio config')
      sessionStorage.phase = '1'
      location.reload()
      return
    }
    await until(
      () => calls.includes('addNote') && !document.body.innerText.includes('pending'),
      'retry after reload',
    )
    if (!calls.includes('storeMediaFile') || requests.length) throw Error('stored media not reused')
    let warned = false
    window.confirm = () => {
      warned = true
      return false
    }
    rows()[0].click()
    await until(() => !$('.send-btn').disabled, 'ready')
    $('.send-btn').click()
    await until(() => warned, 'duplicate warning')
    if (calls.includes('updateNoteFields')) throw Error('duplicate written')
    rows()[0].click()
    rows()[2].click()
    await until(() => !$('.send-btn').disabled, 'word ready')
    disconnected = true
    $('.send-btn').click()
    await until(() => document.body.innerText.includes('1 pending'), 'queue word')
    disconnected = false
    document.dispatchEvent(new Event('visibilitychange'))
    await until(() => rows()[2].querySelector('strong'), 'new marker')
    await until(
      () => !document.body.innerText.includes('pending') && !$('.toast button')?.disabled,
      'word replay',
    )
    all('.toast button')
      .find((b) => b.textContent.trim() === 'Undo')
      .click()
    await until(() => !rows()[2].querySelector('strong'), 'undo marker')
    rows()[2].click()
    loseReply = true
    await until(() => !$('.create-btn').disabled, 'sentence ready')
    $('.create-btn').click()
    await until(() => document.body.innerText.includes('1 pending'), 'uncertain write')
    document.dispatchEvent(new Event('visibilitychange'))
    await wait(250)
    if (calls.filter((action) => action === 'addNote').length !== 2) throw Error('unsafe retry')
    rows()[2].click()
    await until(() => !$('.send-btn').disabled, 'word conflict ready')
    disconnected = true
    $('.send-btn').click()
    await until(() => document.body.innerText.includes('2 pending'), 'second queued word')
    note.fields.S.value = 'external edit'
    disconnected = false
    document.dispatchEvent(new Event('visibilitychange'))
    await until(() => document.body.textContent.includes('Target changed in Anki'), 'word conflict')
    if (calls.filter((action) => action === 'updateNoteFields').length !== 2)
      throw Error('lost edit')
    window.confirm = () => true
    all('.controls button')
      .find((b) => b.textContent.includes('Settings'))
      .click()
    await until(() => $('.card-style'), 'settings')
    rows()[1].click()
    await wait(50)
    const fade = all('label')
      .find((el) => el.textContent.includes('Fade out (ms)'))
      .querySelector('input')
    fade.value = 77
    fade.dispatchEvent(new Event('input', { bubbles: true }))
    all('button')
      .find((el) => el.textContent.includes('Preview audio with these settings'))
      .click()
    await until(() => requests.some((q) => q.audio_config.fade_out_ms === 77), 'draft preview')
    $('.card-style button:last-of-type').click()
    await until(() => styles.length === 2, 'style install')
    if (
      !styles.every(
        (css) =>
          css.includes('#112233') &&
          css.includes('font-size: 24px') &&
          css.includes('.front-examples { display: none; }'),
      )
    )
      throw Error('wrong style')
    // Styles moved with the timeline and settings components still apply.
    const css = (el) => getComputedStyle(el)
    if (
      css($('.settings-page')).position !== 'fixed' ||
      css($('.settings-page .btn')).borderRadius !== '6px' ||
      css(rows()[0]).position !== 'absolute' ||
      css($('.selection-bar .btn, .topbar .btn')).borderRadius !== '6px'
    )
      throw Error('component styles')
    all('.settings-page button')
      .find((b) => b.textContent.trim() === 'Save')
      .click()
    await until(
      () => !$('.settings-page') && document.body.innerText.includes('Settings saved'),
      'save',
    )
    const saved = JSON.parse(localStorage.getItem('mpv_subtitle_tool_settings'))
    if (saved.media.fadeOutMs !== 77) throw Error('saved settings')
    // The style filter hides lines and "show all" brings them back.
    const lines = rows().length
    $('.tl-filter-col.primary .tl-chip').click()
    await until(() => rows().length === 0, 'filter hides')
    $('.tl-chip.show-all').click()
    await until(() => rows().length === lines, 'filter shows')
    finish('passed')
  }
  window.addEventListener('load', () => run().catch((err) => finish(String(err))))
}

const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8').replace(
  '<head>',
  () => '<head><script>(' + exercise.toString() + ')()</script>',
)
let done
const outcome = new Promise((resolve) => (done = resolve))
const server = createServer((req, res) => {
  if (req.url === '/result') {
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
const profile = mkdtempSync(join(tmpdir(), 'subminer-test-'))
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
    '--user-data-dir=' + profile,
    'http://127.0.0.1:' + server.address().port + '/',
  ],
  { windowsHide: true, stdio: 'ignore' },
)
browser.once('error', (err) => done(String(err)))
const timer = setTimeout(() => done('browser timed out'), 30000)
try {
  assert.equal(await outcome, 'passed')
  console.log('Mining browser checks passed')
} finally {
  clearTimeout(timer)
  browser.kill()
  server.closeAllConnections()
  server.close()
}
