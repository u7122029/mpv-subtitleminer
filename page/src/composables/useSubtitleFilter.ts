// A display-only filter that hides subtitle lines by their ASS Style or Name, per track,
// without touching mpv. A line shows only if both its style and its name are enabled.
// Hidden lines drop out of the timeline, so its axis and layout readjust around them.
import { computed, reactive, watch, type ComputedRef, type Ref } from 'vue'
import type { SubtitleMessage, SubtitleTrack } from '../types/subtitles'

export type FilterAxis = 'style' | 'name'

export interface FilterTag {
  value: string
  count: number
  hidden: boolean
}

export interface FilterColumn {
  track: SubtitleTrack
  styleTags: FilterTag[]
  nameTags: FilterTag[]
  /** Only when some line actually carries a name. */
  showNames: boolean
  hasHidden: boolean
}

// Separate from the main settings so it can be cleared independently. Sets are stored as arrays.
const FILTERS_STORAGE_KEY = 'mpv_subtitle_tool_hidden_filters'
type HiddenFilters = Record<SubtitleTrack, Record<FilterAxis, Set<string>>>
type HiddenFiltersSnapshot = Record<SubtitleTrack, Record<FilterAxis, string[]>>
const TRACKS: SubtitleTrack[] = ['primary', 'secondary']
const AXES: FilterAxis[] = ['style', 'name']

function loadHiddenFilters(): HiddenFilters {
  const result: HiddenFilters = {
    primary: { style: new Set(), name: new Set() },
    secondary: { style: new Set(), name: new Set() },
  }
  try {
    const stored = localStorage.getItem(FILTERS_STORAGE_KEY)
    if (!stored) return result
    const parsed = JSON.parse(stored) as Partial<HiddenFiltersSnapshot>
    for (const track of TRACKS)
      for (const axis of AXES)
        for (const value of parsed[track]?.[axis] ?? []) result[track][axis].add(value)
  } catch (err) {
    console.warn('Failed to load filters', err)
  }
  return result
}

export interface SubtitleFilter {
  isVisible: (m: SubtitleMessage) => boolean
  toggle: (track: SubtitleTrack, axis: FilterAxis, value: string) => void
  showAll: (track: SubtitleTrack) => void
  columns: ComputedRef<FilterColumn[]>
}

export function useSubtitleFilter(messages: Readonly<Ref<SubtitleMessage[]>>): SubtitleFilter {
  const hidden = reactive<HiddenFilters>(loadHiddenFilters())

  watch(
    hidden,
    (value) => {
      try {
        const snapshot: HiddenFiltersSnapshot = {
          primary: { style: [...value.primary.style], name: [...value.primary.name] },
          secondary: { style: [...value.secondary.style], name: [...value.secondary.name] },
        }
        localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(snapshot))
      } catch (err) {
        console.warn('Failed to save filters', err)
      }
    },
    { deep: true },
  )

  const isVisible = (m: SubtitleMessage) =>
    !hidden[m.track].style.has(m.style) && !hidden[m.track].name.has(m.name)

  const toggle = (track: SubtitleTrack, axis: FilterAxis, value: string) => {
    const set = hidden[track][axis]
    if (set.has(value)) set.delete(value)
    else set.add(value)
  }

  const showAll = (track: SubtitleTrack) => {
    hidden[track].style.clear()
    hidden[track].name.clear()
  }

  // Distinct values per track in first-seen order, with a line count and hidden state.
  const buildTags = (track: SubtitleTrack, axis: FilterAxis): FilterTag[] => {
    const counts = new Map<string, number>()
    for (const m of messages.value) {
      if (m.track !== track) continue
      const value = axis === 'style' ? m.style : m.name
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    return Array.from(counts, ([value, count]) => ({
      value,
      count,
      hidden: hidden[track][axis].has(value),
    }))
  }

  const columns = computed<FilterColumn[]>(() =>
    TRACKS.map((track) => {
      const nameTags = buildTags(track, 'name')
      return {
        track,
        styleTags: buildTags(track, 'style'),
        nameTags,
        showNames: nameTags.some((t) => t.value !== ''),
        hasHidden: hidden[track].style.size > 0 || hidden[track].name.size > 0,
      }
    }),
  )

  return { isVisible, toggle, showAll, columns }
}
