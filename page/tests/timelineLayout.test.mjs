import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_GAP_PX,
  buildAxis,
  buildRuler,
  layoutLane,
  timeAt,
  yAt,
} from '../src/utils/timelineLayout.ts'

const line = (uid, start, end, subtitle = 'text') => ({
  uid,
  subtitle,
  sub_start: start,
  sub_end: end,
})

test('overlapping lines share the lane side by side, lone lines stay full width', () => {
  const slots = layoutLane([
    line('a', 0, 4, 'a long line with plenty of words in it'),
    line('b', 1, 2, 'short'),
    line('c', 2.5, 3.5, 'short'),
    line('d', 10, 11),
  ])
  assert.equal(slots.has('d'), false)
  const a = slots.get('a')
  const b = slots.get('b')
  assert.equal(a.left, 0)
  assert.equal(b.left, a.width)
  assert.equal(slots.get('c').left, b.left)
  assert.ok(Math.abs(a.width + b.width - 1) < 1e-9)
})

test('long gaps collapse and the axis maps both ways', () => {
  const pps = 80
  const axis = buildAxis([line('a', 10, 12), line('b', 100, 101)], pps)
  assert.equal(axis.start, 10)
  assert.equal(axis.end, 101)
  const gap = axis.segs.find((s) => s.capped)
  assert.equal(gap.y1 - gap.y0, MAX_GAP_PX)
  assert.equal(axis.total, 2 * pps + MAX_GAP_PX + pps)
  for (const t of [10, 11.5, 50, 100.25, 101])
    assert.ok(Math.abs(timeAt(axis, yAt(axis, t)) - t) < 1e-9)
  assert.equal(yAt(axis, 0), 0)
  assert.equal(timeAt(axis, 1e6), 101)

  const ruler = buildRuler(axis, pps)
  assert.ok(ruler.ticks.every((tick) => tick.t <= 12 || tick.t >= 100))
  assert.deepEqual(
    ruler.gaps.map((g) => g.label),
    ['⋯ 1m 28s'],
  )
  assert.equal(buildAxis([], pps).total, 0)
  assert.deepEqual(buildRuler(buildAxis([], pps), pps).ticks, [])
})
