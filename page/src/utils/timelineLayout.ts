// Layout of the vertical subtitle timeline: the time axis, its ruler and overlapping lines.

export interface TimelineLine {
  uid: string
  subtitle: string
  sub_start: number
  sub_end: number
}

/** Timeline zoom range in pixels per second (Settings → Display). */
export const PPS_MIN = 30
export const PPS_MAX = 240
/** Height that long gaps without subtitles are collapsed to. */
export const MAX_GAP_PX = 48

export interface BlockSlot {
  left: number // fraction of inner lane width
  width: number
}

export interface TimelineSegment {
  t0: number
  t1: number
  y0: number
  y1: number
  capped: boolean // a gap whose height was clamped below true scale
}

export interface TimelineAxis {
  start: number
  end: number
  segs: TimelineSegment[]
  total: number
}

// Text "fill demand": clamped char count over clamped duration. A wordy-but-brief line wants
// a wider column; a sparse-but-long one can stay narrow and still look full.
const fillWeight = (m: TimelineLine) =>
  Math.min(80, Math.max(8, m.subtitle.length)) / Math.max(0.8, m.sub_end - m.sub_start)

/**
 * Calendar-style overlap layout for one time-sorted lane. Overlapping lines are first-fit
 * into side-by-side columns, each sized by how densely its text fills the available height,
 * so boxes come out roughly full. Only lines in a multi-column cluster get a slot.
 */
export function layoutLane(list: readonly TimelineLine[]): Map<string, BlockSlot> {
  const out = new Map<string, BlockSlot>()
  let cluster: TimelineLine[] = []
  let clusterEnd = -Infinity
  const flush = () => {
    if (cluster.length === 0) return
    const colEnds: number[] = [] // last sub_end placed in each column
    const colOf = new Map<string, number>()
    for (const m of cluster) {
      let c = 0
      while (c < colEnds.length && (colEnds[c] ?? -Infinity) > m.sub_start) c++
      colEnds[c] = m.sub_end
      colOf.set(m.uid, c)
    }
    const cols = colEnds.length
    if (cols > 1) {
      // Each column's weight = the most text any of its blocks carries.
      const weight = Array.from({ length: cols }, () => 0)
      for (const m of cluster) {
        const c = colOf.get(m.uid) ?? 0
        weight[c] = Math.max(weight[c] ?? 0, fillWeight(m))
      }
      const total = weight.reduce((a, b) => a + b, 0) || cols
      const leftFrac: number[] = []
      let acc = 0
      for (let c = 0; c < cols; c++) {
        leftFrac[c] = acc / total
        acc += weight[c] ?? 0
      }
      for (const m of cluster) {
        const c = colOf.get(m.uid) ?? 0
        out.set(m.uid, { left: leftFrac[c] ?? 0, width: (weight[c] ?? 0) / total })
      }
    }
    cluster = []
    clusterEnd = -Infinity
  }
  for (const m of list) {
    if (cluster.length > 0 && m.sub_start >= clusterEnd) flush()
    cluster.push(m)
    clusterEnd = Math.max(clusterEnd, m.sub_end)
  }
  flush()
  return out
}

/**
 * A piecewise-linear time axis: spans with any subtitle render at `pps`, gaps render at
 * min(true height, MAX_GAP_PX), so silence and seek dead zones don't waste space.
 */
export function buildAxis(lines: readonly TimelineLine[], pps: number): TimelineAxis {
  const segs: TimelineSegment[] = []
  if (lines.length === 0) return { start: 0, end: 1, segs, total: 0 }
  let first = Infinity
  let lastEnd = -Infinity
  for (const m of lines) {
    if (m.sub_start < first) first = m.sub_start
    if (m.sub_end > lastEnd) lastEnd = m.sub_end
  }
  const start = Math.max(0, Math.floor(first))
  const end = Math.ceil(lastEnd)

  const intervals = lines.map((m) => ({ a: m.sub_start, b: m.sub_end })).sort((x, y) => x.a - y.a)
  const covered: { a: number; b: number }[] = []
  for (const iv of intervals) {
    const last = covered[covered.length - 1]
    if (!last || iv.a > last.b) covered.push({ a: iv.a, b: Math.max(iv.b, iv.a) })
    else last.b = Math.max(last.b, iv.b)
  }

  let y = 0
  let cursor = start
  const push = (t0: number, t1: number, isGap: boolean) => {
    if (t1 <= t0) return
    const trueHeight = (t1 - t0) * pps
    const capped = isGap && trueHeight > MAX_GAP_PX
    const h = capped ? MAX_GAP_PX : trueHeight
    segs.push({ t0, t1, y0: y, y1: y + h, capped })
    y += h
  }
  for (const span of covered) {
    if (span.a > cursor) push(cursor, span.a, true)
    push(Math.max(span.a, cursor), span.b, false)
    cursor = Math.max(cursor, span.b)
  }
  if (end > cursor) push(cursor, end, true)
  return { start, end, segs, total: y }
}

/** The vertical position of time `t`, clamped to the axis. */
export function yAt(axis: TimelineAxis, t: number): number {
  const { segs } = axis
  const first = segs[0]
  const lastSeg = segs[segs.length - 1]
  if (!first || !lastSeg) return 0
  if (t <= first.t0) return first.y0
  for (const s of segs) {
    if (t <= s.t1) {
      const f = s.t1 === s.t0 ? 0 : (t - s.t0) / (s.t1 - s.t0)
      return s.y0 + f * (s.y1 - s.y0)
    }
  }
  return lastSeg.y1
}

/** Inverse of `yAt`, for scrubbing on the ruler. Clamped to the axis. */
export function timeAt(axis: TimelineAxis, y: number): number {
  const { segs } = axis
  const first = segs[0]
  const lastSeg = segs[segs.length - 1]
  if (!first || !lastSeg) return 0
  if (y <= first.y0) return first.t0
  for (const s of segs) {
    if (y <= s.y1) {
      const f = s.y1 === s.y0 ? 0 : (y - s.y0) / (s.y1 - s.y0)
      return s.t0 + f * (s.t1 - s.t0)
    }
  }
  return lastSeg.t1
}

const inCappedGap = (axis: TimelineAxis, t: number) =>
  !!axis.segs.find((s) => t >= s.t0 && t <= s.t1)?.capped

/** Seconds between labelled ticks, aiming for about 64 px apart. */
export function tickStep(pps: number): number {
  const target = 64 / pps
  return [1, 2, 5, 10, 15, 20, 30, 60, 120, 300].find((s) => s >= target) ?? 600
}

// Unlabelled ruler marks between the labelled ticks.
const MINOR_TICK_STEP: Record<number, number> = {
  1: 0.25,
  2: 0.5,
  5: 1,
  10: 2,
  15: 5,
  20: 5,
  30: 10,
  60: 15,
  120: 30,
  300: 60,
}

export interface Ruler {
  ticks: { t: number; y: number }[]
  minor: number[]
  gaps: { top: number; height: number; label: string }[]
}

/** Labelled and minor ticks, skipping collapsed gaps, which get a labelled marker instead. */
export function buildRuler(axis: TimelineAxis, pps: number): Ruler {
  const { start, end } = axis
  const step = tickStep(pps)
  const ticks: Ruler['ticks'] = []
  if (axis.segs.length)
    for (let t = Math.ceil(start / step) * step; t <= end; t += step) {
      if (!inCappedGap(axis, t)) ticks.push({ t, y: yAt(axis, t) })
    }
  const minorStep = MINOR_TICK_STEP[step] ?? step / 5
  const minor: number[] = []
  if (axis.segs.length)
    for (let k = Math.ceil(start / minorStep); k * minorStep <= end; k++) {
      const t = k * minorStep
      const ratio = t / step
      if (Math.abs(ratio - Math.round(ratio)) < 1e-6) continue // a labelled tick
      if (!inCappedGap(axis, t)) minor.push(yAt(axis, t))
    }
  const gaps = axis.segs
    .filter((s) => s.capped)
    .map((s) => {
      const secs = Math.round(s.t1 - s.t0)
      const label = secs >= 60 ? `⋯ ${Math.floor(secs / 60)}m ${secs % 60}s` : `⋯ ${secs}s`
      return { top: s.y0, height: s.y1 - s.y0, label }
    })
  return { ticks, minor, gaps }
}
