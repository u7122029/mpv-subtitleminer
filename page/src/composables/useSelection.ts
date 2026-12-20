import { computed, watch, type ComputedRef, type Ref } from 'vue'
import type { Selection } from '../types/subtitles'
import {
  matchingTranslations,
  selectionSpan,
  skippedBetween,
  toggled,
  type TimedLine,
} from '../utils/selection.ts'

type Span<T> = { first: T; last: T }

export interface SelectionState<T> {
  primary: ComputedRef<Set<string>>
  secondary: ComputedRef<Set<string>>
  isSelected: (uid: string) => boolean
  isSelectedSecondary: (uid: string) => boolean
  isAutoSecondary: (uid: string) => boolean
  hasSelection: ComputedRef<boolean>
  togglePrimary: (line: T) => void
  toggleSecondary: (line: T) => void
  clear: () => void
  /** Selected primary lines, in timeline order. */
  selectedPrimary: ComputedRef<T[]>
  /** Selected secondary lines, or the automatic matches without a manual selection. */
  selectedSecondary: ComputedRef<T[]>
  autoSecondary: ComputedRef<T[]>
  span: ComputedRef<Span<T> | null>
  range: ComputedRef<Span<T> | null>
  gapCount: ComputedRef<number>
  fillGaps: () => void
  generation: () => number
}

/**
 * The active player's primary and secondary selections and the rules built on them.
 * `selection` is the active session's selection; both columns are always read and
 * replaced together.
 */
export function useSelection<T extends TimedLine>(
  selection: Readonly<Ref<Selection>>,
  primaryLines: Readonly<Ref<T[]>>,
  secondaryLines: Readonly<Ref<T[]>>,
  scope: Readonly<Ref<number | undefined>>,
): SelectionState<T> {
  const primary = computed(() => selection.value.primary)
  const secondary = computed(() => selection.value.secondary)

  const isSelected = (uid: string) => primary.value.has(uid)
  const isSelectedSecondary = (uid: string) => secondary.value.has(uid)
  const hasSelection = computed(() => primary.value.size > 0 || secondary.value.size > 0)

  // Free selection within a column: clicking toggles a line, with no contiguity rule.
  const togglePrimary = (line: T) => {
    selection.value.primary = toggled(primary.value, line.uid)
  }
  const toggleSecondary = (line: T) => {
    selection.value.secondary = toggled(secondary.value, line.uid)
  }
  const clear = () => {
    selection.value.primary = new Set()
    selection.value.secondary = new Set()
  }

  const selectedPrimary = computed(() => primaryLines.value.filter((m) => isSelected(m.uid)))

  // Without a manual secondary selection, the translations that line up with the primary
  // lines are used. Clicking any secondary line switches to a manual selection.
  const autoSecondary = computed(() =>
    secondary.value.size ? [] : matchingTranslations(selectedPrimary.value, secondaryLines.value),
  )
  const autoSecondaryUids = computed(() => new Set(autoSecondary.value.map((m) => m.uid)))
  const isAutoSecondary = (uid: string) => autoSecondaryUids.value.has(uid)
  const selectedSecondary = computed(() =>
    secondary.value.size === 0
      ? autoSecondary.value
      : secondaryLines.value.filter((m) => isSelectedSecondary(m.uid)),
  )

  const span = computed(() => selectionSpan(selectedPrimary.value))
  /** The span of a multi-line primary selection, for the range audio button. */
  const range = computed(() => (primary.value.size < 2 ? null : span.value))

  const skippedPrimary = computed(() => skippedBetween(primaryLines.value, primary.value))
  const skippedSecondary = computed(() => skippedBetween(secondaryLines.value, secondary.value))
  const gapCount = computed(() => skippedPrimary.value.length + skippedSecondary.value.length)
  const fillGaps = () => {
    if (skippedPrimary.value.length)
      selection.value.primary = new Set([
        ...primary.value,
        ...skippedPrimary.value.map((m) => m.uid),
      ])
    if (skippedSecondary.value.length)
      selection.value.secondary = new Set([
        ...secondary.value,
        ...skippedSecondary.value.map((m) => m.uid),
      ])
  }

  // Bumped by any change of player or selection, so a write can tell whether the
  // selection it started from is still the one on screen.
  let generation = 0
  watch(
    [scope, primary, secondary],
    () => {
      generation++
    },
    { deep: true, flush: 'sync' },
  )

  return {
    primary,
    secondary,
    isSelected,
    isSelectedSecondary,
    isAutoSecondary,
    hasSelection,
    togglePrimary,
    toggleSecondary,
    clear,
    selectedPrimary,
    selectedSecondary,
    autoSecondary,
    span,
    range,
    gapCount,
    fillGaps,
    generation: () => generation,
  }
}
