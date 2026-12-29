import test from 'node:test'
import assert from 'node:assert/strict'
import { computed, nextTick, ref } from 'vue'
import {
  matchingTranslations,
  pruneSelection,
  selectionSpan,
  skippedBetween,
} from '../src/utils/selection.ts'
import { useSelection } from '../src/composables/useSelection.ts'
import {
  HISTORY_LIMIT,
  onSelectedTrack,
  usePlayerSessions,
} from '../src/composables/usePlayerSessions.ts'
import { trackOptionLabel } from '../src/utils/trackLabel.ts'
import { useMediaRequests } from '../src/composables/useMediaRequests.ts'
import { parseSubtitleMessage } from '../src/utils/serverMessages.ts'

const line = (id, start, end, track = 'primary', extra = {}) => ({
  id,
  uid: `p-${track}-${id}`,
  subtitle: `line ${id}`,
  track,
  sub_start: start,
  sub_end: end,
  ...extra,
})

test('translations match by midpoint within the primary span, with slack', () => {
  const primary = [line(1, 10, 12), line(2, 11, 14)]
  const secondary = [
    line(1, 9, 10.5, 'secondary'), // midpoint 9.75, inside 9.7–14.3
    line(2, 12, 13, 'secondary'),
    line(3, 14.2, 15, 'secondary'), // midpoint 14.6, outside
    line(4, 8, 9, 'secondary'),
  ]
  assert.deepEqual(
    matchingTranslations(primary, secondary).map((m) => m.id),
    [1, 2],
  )
  assert.deepEqual(matchingTranslations([], secondary), [])
})

test('gaps, spans and pruning', () => {
  const list = [line(1, 0, 1), line(2, 1, 2), line(3, 2, 3), line(4, 2.5, 5)]
  const uids = (ids) => new Set(ids.map((id) => `p-primary-${id}`))
  assert.deepEqual(
    skippedBetween(list, uids([1, 3])).map((m) => m.id),
    [2],
  )
  assert.deepEqual(skippedBetween(list, uids([])), [])
  const span = selectionSpan([list[0], list[3], list[2]])
  assert.equal(span.first.id, 1)
  assert.equal(span.last.id, 4)
  const selection = { primary: uids([1, 2]), secondary: new Set(['s']) }
  assert.equal(pruneSelection(selection, ['p-primary-1', 's']), true)
  assert.deepEqual([...selection.primary], ['p-primary-2'])
  assert.equal(selection.secondary.size, 0)
  assert.equal(pruneSelection(selection, ['missing']), false)
})

test('both columns are selected together, with automatic translations', async () => {
  const selection = ref({ primary: new Set(), secondary: new Set() })
  const primary = ref([line(1, 0, 2), line(2, 2, 4), line(3, 4, 6)])
  const secondary = ref([line(1, 0.5, 1.5, 'secondary'), line(2, 4.2, 5, 'secondary')])
  const port = ref(1)
  const s = useSelection(selection, primary, secondary, port)
  s.togglePrimary(primary.value[0])
  assert.deepEqual(
    s.selectedSecondary.value.map((m) => m.id),
    [1],
  )
  assert.ok(s.isAutoSecondary(secondary.value[0].uid))
  s.togglePrimary(primary.value[2])
  assert.equal(s.gapCount.value, 1)
  s.fillGaps()
  assert.equal(s.selectedPrimary.value.length, 3)
  assert.equal(s.range.value.last.id, 3)
  // A manual secondary choice replaces the automatic one.
  s.toggleSecondary(secondary.value[1])
  assert.deepEqual(
    s.selectedSecondary.value.map((m) => m.id),
    [2],
  )
  const before = s.generation()
  port.value = 2
  await nextTick()
  assert.ok(s.generation() > before)
  s.clear()
  assert.equal(s.hasSelection.value, false)
})

function sessionsWithMedia() {
  const sent = []
  const media = useMediaRequests((payload, port) => sent.push({ payload, port }) > 0)
  const removed = []
  const cleared = []
  const sessions = usePlayerSessions({
    cancelRequests: (port, reason) => media.cancel(reason, port),
    forgetMedia: () => {},
    lineRemoved: (l) => removed.push(l.uid),
    cleared: (port) => cleared.push(port),
  })
  const subtitle = (port, id) =>
    parseSubtitleMessage(
      { id, subtitle: `s${id}`, sub_start: id, sub_end: id + 1 },
      port,
      sessions.sessionFor(port).session,
    )
  return { media, sent, sessions, removed, cleared, subtitle }
}

test('lines leaving the window take their selection with them', () => {
  const { sessions, removed, subtitle } = sessionsWithMedia()
  sessions.identify(7, 'a')
  const session = sessions.sessionFor(7)
  for (let id = 1; id <= HISTORY_LIMIT; id++) sessions.append(7, subtitle(7, id))
  session.selection.primary = new Set(['7-a-1', '7-a-2', `7-a-${HISTORY_LIMIT}`])
  session.selection.secondary = new Set(['7-a-2'])
  sessions.append(7, subtitle(7, HISTORY_LIMIT + 1))
  sessions.append(7, subtitle(7, HISTORY_LIMIT + 2))
  assert.equal(session.messages.length, HISTORY_LIMIT)
  assert.deepEqual(removed, ['7-a-1', '7-a-2'])
  assert.deepEqual([...session.selection.primary], [`7-a-${HISTORY_LIMIT}`])
  assert.equal(session.selection.secondary.size, 0)
  // History replay skips lines already seen and reports the newest one added.
  const newest = sessions.appendHistory(7, [subtitle(7, 5), subtitle(7, HISTORY_LIMIT + 3)])
  assert.equal(newest.id, HISTORY_LIMIT + 3)
  assert.equal(session.messages.length, HISTORY_LIMIT)
})

test('each column shows only lines from the track selected there', () => {
  const { sessions } = sessionsWithMedia()
  const session = sessions.sessionFor(7)
  const from = (track, trackId) => ({ track, trackId })
  const shown = (...args) => onSelectedTrack(session, from(...args))
  const [ja, en, signs] = [5, 1, 2].map((id) => ({ id }))
  // Servers that don't list tracks show everything, as before.
  assert.ok(shown('primary', 9))

  const available = [en, signs, ja]
  sessions.setTracks(7, { primary: ja, secondary: signs, available })
  assert.deepEqual([shown('primary', 5), shown('primary', 1)], [true, false])
  assert.deepEqual([shown('secondary', 2), shown('secondary', 1)], [true, false])
  assert.ok(shown('primary', null))
  sessions.setTracks(7, { primary: en, secondary: null, available })
  assert.deepEqual([shown('primary', 5), shown('primary', 1)], [false, true])
  assert.equal(shown('secondary', 2), false)

  // Closing the file keeps the lines of the last tracks; the next file has its own ids.
  sessions.setTracks(7, { primary: null, secondary: null, available: [] })
  assert.deepEqual([shown('primary', 5), shown('primary', 1)], [false, true])
  sessions.changeMedia(7, 'next.mkv')
  assert.ok(shown('primary', 5))
})

test('track names in the menu say when a track has little or no text', () => {
  const track = { id: 2, title: null, lang: 'en', forced: false, image: false, external: false }
  assert.equal(trackOptionLabel(track), '2: en')
  assert.equal(
    trackOptionLabel({ ...track, title: 'English (Signs & Songs)', forced: true }),
    '2: English (Signs & Songs) · en',
  )
  assert.equal(
    trackOptionLabel({ ...track, forced: true, image: true, external: true }),
    '2: en · separate file · pictures, no text · signs or forced only',
  )
})

test('a reconnect keeps the session; a new server on the port starts over', async () => {
  const { sessions, media, sent, cleared, subtitle } = sessionsWithMedia()
  assert.equal(sessions.identify(7, 'a'), true)
  sessions.changeMedia(7, 'film.mkv')
  sessions.append(7, subtitle(7, 1))
  sessions.sessionFor(7).selection.primary = new Set(['7-a-1'])
  // A reconnect to the same session (and file) keeps lines and selection.
  assert.equal(sessions.identify(7, 'a'), false)
  sessions.changeMedia(7, 'film.mkv')
  assert.equal(sessions.sessionFor(7).messages.length, 1)
  assert.equal(sessions.sessionFor(7).selection.primary.size, 1)

  // A preview is in flight when a different server appears on the same port.
  const preview = media.request('audio-7-a-1', 7, { request: 'audio', id: 1 }, 1)
  const requestId = sent.at(-1).payload.request_id
  assert.equal(sessions.identify(7, 'b'), true)
  await assert.rejects(preview, /subtitles cleared/)
  const session = sessions.sessionFor(7)
  assert.equal(session.messages.length, 0)
  assert.equal(session.selection.primary.size, 0)
  assert.equal(session.lastId, 0)
  assert.equal(session.path, null)
  // The first session, the first file and the new session each started from empty.
  assert.deepEqual(cleared, [7, 7, 7])
  // The old server's late reply finds nothing to fill in.
  media.receive({ type: 'audio', request_id: requestId, data: 'YQ==' }, 7)
  assert.equal(media.loadingMedia['audio-7-a-1'], undefined)
  // Lines from the new session get new ids.
  assert.equal(subtitle(7, 1).uid, '7-b-1')
})

test('a disconnect stops requests and forgets the position but keeps lines', async () => {
  const { sessions, media, subtitle } = sessionsWithMedia()
  sessions.identify(7, 'a')
  sessions.append(7, subtitle(7, 1))
  sessions.setPosition(7, { time: 3, paused: false, speed: 1 })
  assert.equal(sessions.positionOf(7).time, 3)
  const pending = media.request('thumb-7-a-1', 7, { request: 'thumbnail', id: 1 }, 1)
  sessions.disconnected(7)
  await assert.rejects(pending, /disconnected/)
  assert.equal(sessions.positionOf(7), undefined)
  assert.equal(sessions.sessionFor(7).messages.length, 1)
})
