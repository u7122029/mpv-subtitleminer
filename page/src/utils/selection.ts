// Pure selection rules for the timeline: matching translations, gaps and pruning.
import type { Selection } from '../types/subtitles'

/** The fields of a subtitle line that selection rules depend on. */
export interface TimedLine {
  uid: string
  id: number
  sub_start: number
  sub_end: number
}

/** Slack, in seconds, allowed for timing drift when matching translations. */
export const AUTO_MATCH_SLACK_SEC = 0.3

export const sortByTime = (a: TimedLine, b: TimedLine): number =>
  a.sub_start - b.sub_start || a.id - b.id

/**
 * Secondary (translation) lines that line up with the primary lines in time: a line
 * matches if its midpoint falls within the primary span, plus some slack for drift.
 */
export function matchingTranslations<T extends TimedLine>(
  primary: readonly TimedLine[],
  secondary: readonly T[],
  slack = AUTO_MATCH_SLACK_SEC,
): T[] {
  if (primary.length === 0) return []
  const start = Math.min(...primary.map((m) => m.sub_start)) - slack
  const end = Math.max(...primary.map((m) => m.sub_end)) + slack
  return secondary.filter((m) => {
    const mid = (m.sub_start + m.sub_end) / 2
    return mid >= start && mid <= end
  })
}

/**
 * Lines left out between selected ones in a column. The audio clip runs from the first
 * selected line to the last, so it includes them, while the card text doesn't.
 */
export function skippedBetween<T extends TimedLine>(
  list: readonly T[],
  selected: ReadonlySet<string>,
): T[] {
  const first = list.findIndex((m) => selected.has(m.uid))
  if (first === -1) return []
  let last = first
  list.forEach((m, i) => {
    if (selected.has(m.uid)) last = i
  })
  return list.slice(first, last + 1).filter((m) => !selected.has(m.uid))
}

/** The first selected line and the one that ends last, or null without a selection. */
export function selectionSpan<T extends TimedLine>(
  selected: readonly T[],
): { first: T; last: T } | null {
  const first = selected[0]
  if (!first) return null
  const last = selected.reduce((a, b) => (a.sub_end > b.sub_end ? a : b))
  return { first, last }
}

/** A copy of `set` with `uid` added or removed. */
export function toggled(set: ReadonlySet<string>, uid: string): Set<string> {
  const next = new Set(set)
  if (next.has(uid)) next.delete(uid)
  else next.add(uid)
  return next
}

/** Removes lines that left the timeline from both columns. Returns whether any were selected. */
export function pruneSelection(selection: Selection, uids: Iterable<string>): boolean {
  let changed = false
  for (const uid of uids) {
    changed = selection.primary.delete(uid) || changed
    changed = selection.secondary.delete(uid) || changed
  }
  return changed
}

export const emptySelection = (): Selection => ({ primary: new Set(), secondary: new Set() })
