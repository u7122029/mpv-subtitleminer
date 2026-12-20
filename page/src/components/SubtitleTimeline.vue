<script setup lang="ts">
  // The two-column vertical timeline: header, style/name filter chips, the time ruler,
  // subtitle blocks and the playhead. Scrubbing and column resizing are handled here,
  // with their pointer listeners, and reported to the page as events.
  import { computed, ref } from 'vue'
  import TimelinePlayhead from './TimelinePlayhead.vue'
  import type { SubtitleMessage, SubtitleTrack } from '../types/subtitles'
  import type { DisplaySettings } from '../types/settings'
  import type { FilterAxis, FilterColumn } from '../composables/useSubtitleFilter'
  import { buildAxis, buildRuler, layoutLane, timeAt, yAt } from '../utils/timelineLayout'
  import { formatTimestamp } from '../utils/time'

  const props = defineProps<{
    primary: SubtitleMessage[]
    secondary: SubtitleMessage[]
    display: DisplaySettings
    filterColumns: FilterColumn[]
    isSelected: (uid: string) => boolean
    isSelectedSecondary: (uid: string) => boolean
    isAutoSecondary: (uid: string) => boolean
    isMined: (text: string) => boolean
    cleanSentence: (text: string) => string
    cleanSecondary: (text: string) => string
    loadingMedia: Record<string, number>
    thumbnailKey: (msg: SubtitleMessage) => string
    rangeAnchorUid: string | null
    rangeAudioLoading: boolean
    playheadTime: () => number | null
    /** Whether mpv is connected, so the ruler can be dragged. */
    connected: boolean
    /** Whether the active player has reported a position to seek from. */
    canSeek: () => boolean
  }>()

  const emit = defineEmits<{
    (e: 'toggle-primary' | 'toggle-secondary' | 'play-audio', msg: SubtitleMessage): void
    (e: 'thumb-click' | 'thumb-enter', msg: SubtitleMessage, event: MouseEvent): void
    (e: 'thumb-leave', uid: string): void
    (e: 'play-range'): void
    (e: 'toggle-filter', track: SubtitleTrack, axis: FilterAxis, value: string): void
    (e: 'show-all', track: SubtitleTrack): void
    (e: 'update:show-secondary', value: boolean): void
    (e: 'update:column-fraction', value: number): void
    (e: 'scrub', time: number, phase: 'start' | 'move' | 'end'): void
  }>()

  const visible = computed(() => [...props.primary, ...props.secondary])
  const axis = computed(() => buildAxis(visible.value, props.display.timelineZoom))
  const ruler = computed(() => buildRuler(axis.value, props.display.timelineZoom))
  const yFor = (t: number) => yAt(axis.value, t)

  const blockLayout = computed(() => {
    const map = layoutLane(props.primary)
    for (const [uid, slot] of layoutLane(props.secondary)) map.set(uid, slot)
    return map
  })
  const slotOf = (m: SubtitleMessage) => blockLayout.value.get(m.uid)

  const blockStyle = (m: SubtitleMessage) => {
    const top = yFor(m.sub_start)
    const slot = slotOf(m)
    const style: Record<string, string> = {
      top: `${top}px`,
      '--tl-h': `${Math.max(40, yFor(m.sub_end) - top)}px`,
    }
    if (slot) {
      style['--left'] = String(slot.left)
      style['--width'] = String(slot.width)
    }
    return style
  }

  // ── Filter chips ─────────────────────────────────────────────────────────────────────
  // The chip row collapses to a slim bar, which flags an active filter.
  const filterCollapsed = ref(false)
  const anyFilterHidden = computed(() => props.filterColumns.some((c) => c.hasHidden))
  const tagLabel = (value: string) => value || '(none)'

  // Hovering a chip lights up the blocks it controls in its track and dims the rest.
  const hoveredFilter = ref<{ track: SubtitleTrack; axis: FilterAxis; value: string } | null>(null)
  const blockHoverClass = (m: SubtitleMessage): '' | 'hl' | 'dim' => {
    const hf = hoveredFilter.value
    if (!hf || m.track !== hf.track) return ''
    return (hf.axis === 'style' ? m.style : m.name) === hf.value ? 'hl' : 'dim'
  }
  // Hovering a block lights up its own Style and Name chips.
  const hoveredBlock = ref<{ track: SubtitleTrack; style: string; name: string } | null>(null)
  const chipHighlighted = (track: SubtitleTrack, axis: FilterAxis, value: string): boolean => {
    const hb = hoveredBlock.value
    if (!hb || hb.track !== track) return false
    return (axis === 'style' ? hb.style : hb.name) === value
  }

  // ── Column resizing ──────────────────────────────────────────────────────────────────
  // The split is primary's share of the width after the fixed time gutter, clamped so
  // neither column can be dragged away entirely.
  const GUTTER_PX = 56
  const COLUMN_FRAC_MIN = 0.2
  const COLUMN_FRAC_MAX = 0.8
  const bodyRef = ref<HTMLElement | null>(null)
  const columnDragging = ref(false)

  function startColumnDrag(e: PointerEvent) {
    const body = bodyRef.value
    if (!body) return
    e.preventDefault()
    const handle = e.currentTarget as HTMLElement
    handle.setPointerCapture(e.pointerId)
    columnDragging.value = true
    const onMove = (ev: PointerEvent) => {
      const rect = body.getBoundingClientRect()
      const inner = rect.width - GUTTER_PX
      if (inner <= 0) return
      const frac = (ev.clientX - rect.left - GUTTER_PX) / inner
      emit('update:column-fraction', Math.min(COLUMN_FRAC_MAX, Math.max(COLUMN_FRAC_MIN, frac)))
    }
    const onUp = (ev: PointerEvent) => {
      columnDragging.value = false
      handle.releasePointerCapture(ev.pointerId)
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onUp)
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onUp)
  }

  // ── Scrubbing: drag on the ruler (or the playhead's time label) ──────────────────────
  let scrubbing = false
  let scrubLast = 0

  function scrubTimeAt(e: PointerEvent): number | null {
    const body = bodyRef.value
    if (!body) return null
    return timeAt(axis.value, e.clientY - body.getBoundingClientRect().top)
  }

  function onScrubStart(e: PointerEvent) {
    if (e.button !== 0 || !props.canSeek() || axis.value.total <= 0) return
    const target = e.target as Element | null
    if (!target?.closest('.tl-gutter, .playhead-label')) return
    const t = scrubTimeAt(e)
    if (t === null) return
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    scrubbing = true
    scrubLast = t
    emit('scrub', t, 'start')
  }

  function onScrubMove(e: PointerEvent) {
    if (!scrubbing) return
    const t = scrubTimeAt(e)
    if (t === null) return
    scrubLast = t
    emit('scrub', t, 'move')
  }

  function onScrubEnd() {
    if (!scrubbing) return
    scrubbing = false
    emit('scrub', scrubLast, 'end')
  }

  defineExpose({
    /** The vertical offset of time `t` within the timeline body. */
    offsetOf: yFor,
  })
</script>

<template>
  <div
    class="timeline"
    :class="{ 'hide-secondary': !display.showSecondaryColumn }"
    :style="{ '--primary-frac': display.primaryColumnFraction }"
  >
    <div class="tl-sticky">
      <div class="tl-head">
        <div class="tl-head-gutter">time</div>
        <div class="tl-head-col primary">
          <span>Primary</span>
          <button
            v-if="!display.showSecondaryColumn"
            class="tl-head-toggle"
            type="button"
            title="Show secondary column"
            @click="emit('update:show-secondary', true)"
          >
            + Secondary
          </button>
        </div>
        <div class="tl-head-col secondary">
          <span>Secondary</span>
          <button
            class="tl-head-toggle"
            type="button"
            title="Hide secondary column"
            @click="emit('update:show-secondary', false)"
          >
            Hide
          </button>
        </div>
        <div
          class="tl-divider"
          :class="{ dragging: columnDragging }"
          title="Drag to resize columns"
          @pointerdown="startColumnDrag"
        ></div>
      </div>

      <!-- Style/Name filter chips: a UI-only display filter. Each chip toggles whether
           lines with that ASS Style or Name show in its column; nothing is sent to mpv. -->
      <div class="tl-filter" :class="{ collapsed: filterCollapsed }">
        <button
          class="tl-filter-toggle"
          type="button"
          :title="filterCollapsed ? 'Show style/name filters' : 'Hide style/name filters'"
          :aria-expanded="!filterCollapsed"
          @click="filterCollapsed = !filterCollapsed"
        >
          <svg
            class="chev"
            viewBox="0 0 24 24"
            width="12"
            height="12"
            fill="none"
            stroke="currentColor"
            stroke-width="2.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
        <button
          v-if="filterCollapsed"
          class="tl-filter-summary"
          type="button"
          @click="filterCollapsed = false"
        >
          Style / Name filter
          <span v-if="anyFilterHidden" class="tl-filter-active">· active</span>
        </button>
        <div
          v-for="col in filterColumns"
          v-show="!filterCollapsed"
          :key="col.track"
          class="tl-filter-col"
          :class="col.track"
        >
          <!-- Style and Name each get their own row so the two axes don't run together. -->
          <div v-if="col.styleTags.length" class="tl-filter-group">
            <span class="tl-filter-label">Style:</span>
            <button
              v-for="tag in col.styleTags"
              :key="`s-${tag.value}`"
              class="tl-chip"
              :class="{ off: tag.hidden, hot: chipHighlighted(col.track, 'style', tag.value) }"
              type="button"
              :title="`${tag.hidden ? 'Show' : 'Hide'} ${tagLabel(tag.value)} (${tag.count})`"
              @click="emit('toggle-filter', col.track, 'style', tag.value)"
              @mouseenter="hoveredFilter = { track: col.track, axis: 'style', value: tag.value }"
              @mouseleave="hoveredFilter = null"
            >
              <span class="tl-chip-text">{{ tagLabel(tag.value) }}</span>
              <span class="tl-chip-count">{{ tag.count }}</span>
            </button>
          </div>
          <div v-if="col.showNames" class="tl-filter-group">
            <span class="tl-filter-label">Name:</span>
            <button
              v-for="tag in col.nameTags"
              :key="`n-${tag.value}`"
              class="tl-chip"
              :class="{ off: tag.hidden, hot: chipHighlighted(col.track, 'name', tag.value) }"
              type="button"
              :title="`${tag.hidden ? 'Show' : 'Hide'} ${tagLabel(tag.value)} (${tag.count})`"
              @click="emit('toggle-filter', col.track, 'name', tag.value)"
              @mouseenter="hoveredFilter = { track: col.track, axis: 'name', value: tag.value }"
              @mouseleave="hoveredFilter = null"
            >
              <span class="tl-chip-text">{{ tagLabel(tag.value) }}</span>
              <span class="tl-chip-count">{{ tag.count }}</span>
            </button>
          </div>
          <button
            v-if="col.hasHidden"
            class="tl-chip show-all"
            type="button"
            title="Show all in this column"
            @click="emit('show-all', col.track)"
          >
            show all
          </button>
        </div>
      </div>
    </div>

    <div
      ref="bodyRef"
      class="tl-body"
      :style="{ height: `${axis.total}px` }"
      @pointerdown="onScrubStart"
      @pointermove="onScrubMove"
      @pointerup="onScrubEnd"
      @pointercancel="onScrubEnd"
    >
      <div
        class="tl-gutter"
        :class="{ scrubbable: connected }"
        :title="connected ? 'Drag to scrub through the video' : undefined"
      >
        <div
          v-for="y in ruler.minor"
          :key="`minor-${y}`"
          class="tl-tick minor"
          :style="{ top: `${y}px` }"
        ></div>
        <div
          v-for="tick in ruler.ticks"
          :key="tick.t"
          class="tl-tick"
          :style="{ top: `${tick.y}px` }"
        >
          <span class="tl-tick-label">{{ formatTimestamp(tick.t) }}</span>
        </div>
      </div>

      <!-- Faint lines across both columns at each labelled tick, behind the subtitles. -->
      <div
        v-for="tick in ruler.ticks"
        :key="`grid-${tick.t}`"
        class="tl-gridline"
        :style="{ top: `${tick.y}px` }"
      ></div>

      <div
        v-for="(gap, i) in ruler.gaps"
        :key="`gap-${i}`"
        class="tl-gap"
        :style="{ top: `${gap.top}px`, height: `${gap.height}px` }"
      >
        <span class="tl-gap-label">{{ gap.label }}</span>
      </div>

      <div class="tl-lane primary">
        <div
          v-for="message in primary"
          :key="message.uid"
          class="tl-block"
          :class="[
            { sel: isSelected(message.uid), cal: !!slotOf(message) },
            blockHoverClass(message),
          ]"
          :style="blockStyle(message)"
          @click="emit('toggle-primary', message)"
          @mouseenter="
            hoveredBlock = { track: message.track, style: message.style, name: message.name }
          "
          @mouseleave="hoveredBlock = null"
        >
          <span class="tl-text" :style="{ fontSize: display.subtitleFontSize + '%' }"
            ><strong
              v-if="isMined(cleanSentence(message.subtitle))"
              title="Already mined"
              style="color: #69dbab"
              >✓ </strong
            >{{ cleanSentence(message.subtitle) }}</span
          >
          <div class="tl-actions">
            <button
              class="icon-btn compact"
              :class="{ loading: loadingMedia[thumbnailKey(message)], active: message.thumbnail }"
              title="Screenshot (hover to preview)"
              @click.stop="emit('thumb-click', message, $event)"
              @mouseenter="emit('thumb-enter', message, $event)"
              @mouseleave="emit('thumb-leave', message.uid)"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
            </button>
            <button
              class="icon-btn compact"
              :class="{ loading: loadingMedia[`audio-${message.uid}`], active: message.audio }"
              title="Play audio"
              @click.stop="emit('play-audio', message)"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            </button>
            <button
              v-if="rangeAnchorUid === message.uid"
              class="icon-btn compact"
              :class="{ loading: rangeAudioLoading }"
              :disabled="rangeAudioLoading"
              title="Play selected range"
              @click.stop="emit('play-range')"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      <div class="tl-lane secondary">
        <div
          v-for="message in secondary"
          :key="message.uid"
          class="tl-block secondary"
          :class="[
            {
              sel: isSelectedSecondary(message.uid),
              auto: isAutoSecondary(message.uid),
              cal: !!slotOf(message),
            },
            blockHoverClass(message),
          ]"
          :style="blockStyle(message)"
          @click="emit('toggle-secondary', message)"
          @mouseenter="
            hoveredBlock = { track: message.track, style: message.style, name: message.name }
          "
          @mouseleave="hoveredBlock = null"
        >
          <span class="tl-text" :style="{ fontSize: display.secondaryFontSize + '%' }">{{
            cleanSecondary(message.subtitle)
          }}</span>
        </div>
      </div>

      <TimelinePlayhead
        v-if="axis.total > 0"
        :time-now="playheadTime"
        :y-for="yFor"
        :start="axis.start"
        :end="axis.end"
      />
    </div>
  </div>
</template>

<style scoped>
  .icon-btn {
    border: none;
    background: none;
    color: #aeb6c5;
    cursor: pointer;
    font-size: 1.4rem;
    padding: 4px;
    border-radius: 4px;
  }

  .icon-btn:hover {
    background: #2a313c;
    color: #fff;
  }

  /* ── two-column vertical timeline ─────────────────────────────── */
  .timeline {
    position: relative;
  }

  /* Header + filter chip row share one sticky wrapper so both stay pinned together while the
     timeline body scrolls (two separate sticky siblings would overlap at top: 0). */
  /* Above the timeline body's hovered blocks (z-index 5) and the divider (7) so the pinned
     header/filter always stays on top of subtitles scrolling under it. */
  .tl-sticky {
    position: sticky;
    top: 0;
    z-index: 10;
  }

  .tl-head {
    position: relative;
    display: flex;
    background: #1b1f26;
    border-bottom: 1px solid #252b34;
    font-size: 0.76em;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #7c8aa1;
  }

  .tl-filter {
    display: flex;
    align-items: flex-start;
    background: #15191f;
    border-bottom: 1px solid #252b34;
  }

  /* Collapse toggle occupies the 56px gutter slot so the columns still line up with the lanes. */
  .tl-filter-toggle {
    flex: none;
    width: 56px;
    align-self: stretch;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    background: transparent;
    border: none;
    color: #7c8aa1;
    cursor: pointer;
  }
  .tl-filter-toggle:hover {
    color: #e9edf2;
  }
  .tl-filter-toggle .chev {
    transition: transform 0.15s ease;
  }
  .tl-filter.collapsed .tl-filter-toggle .chev {
    transform: rotate(-90deg);
  }

  .tl-filter-summary {
    flex: 1;
    align-self: stretch;
    text-align: left;
    padding: 7px 0;
    background: transparent;
    border: none;
    color: #5f6b7d;
    font: inherit;
    font-size: 0.72em;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    cursor: pointer;
  }
  .tl-filter-summary:hover {
    color: #a7b4c7;
  }
  .tl-filter-active {
    color: #5a9aca;
    letter-spacing: 0;
  }

  .tl-filter-col {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 5px;
    padding: 6px 10px 7px 14px;
    min-width: 0;
  }

  /* One row per axis (Style row, Name row); chips wrap within the row. */
  .tl-filter-group {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 5px;
    min-width: 0;
  }

  /* Match the lane/header geometry exactly (calc width for primary, fill for secondary) so
     each column's chips sit under their column. */
  .tl-filter-col.primary {
    flex: none;
    width: calc((100% - 56px) * var(--primary-frac, 0.5));
  }

  .tl-filter-col.secondary {
    flex: 1 1 0;
  }

  .tl-filter-col + .tl-filter-col {
    border-left: 1px solid #252b34;
  }

  .tl-filter-label {
    flex: none;
    /* fixed width so the Style: and Name: rows line their chips up at the same x */
    min-width: 3.4em;
    font-size: 0.66em;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: #5f6b7d;
  }

  .tl-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 16ch;
    padding: 2px 7px;
    border: 1px solid #2f3742;
    border-radius: 11px;
    background: #232934;
    color: #c4cedd;
    font: inherit;
    font-size: 0.74em;
    line-height: 1.4;
    cursor: pointer;
    transition:
      background 0.13s ease,
      border-color 0.13s ease,
      color 0.13s ease,
      opacity 0.13s ease;
  }

  .tl-chip:hover {
    background: #2e3643;
    border-color: #3a4350;
    color: #eef2f7;
  }

  /* Reverse preview: chip lit up because its matching block is being hovered. */
  .tl-chip.hot {
    background: #2e3643;
    border-color: #aeb9c9;
    color: #eef2f7;
    box-shadow: 0 0 0 1px rgba(174, 185, 201, 0.4);
  }

  .tl-chip-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tl-chip-count {
    flex: none;
    font-variant-numeric: tabular-nums;
    font-size: 0.92em;
    color: #7c8aa1;
  }

  /* Hidden (filtered-out) value: dimmed + struck so it reads as "off". */
  .tl-chip.off {
    background: #1a1e25;
    border-color: #272d37;
    color: #616c7d;
    opacity: 0.75;
  }
  .tl-chip.off .tl-chip-text {
    text-decoration: line-through;
  }
  .tl-chip.off .tl-chip-count {
    color: #4d5664;
  }

  .tl-chip.show-all {
    border-style: dashed;
    border-radius: 6px;
    color: #8c97a8;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    font-size: 0.66em;
  }

  .tl-head-gutter {
    flex: none;
    width: 56px;
    padding: 9px 0 9px 10px;
  }

  .tl-head-col {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 10px 5px 14px;
    min-width: 0;
  }

  /* Header columns must use the SAME geometry as the lanes/divider below (which position by
     calc((100% - 56px) * frac)), not flex proportions: each column's fixed padding + the 1px
     inter-column border don't scale with the fraction, so a flex split only lines up near
     frac=0.5 and drifts ~15px at the extremes. Give primary the exact calc width and let
     secondary fill the rest; box-sizing:border-box keeps padding/border inside the box. */
  .tl-head-col.primary {
    flex: none;
    width: calc((100% - 56px) * var(--primary-frac, 0.5));
  }

  .tl-head-col.secondary {
    flex: 1 1 0;
  }

  .tl-head-col + .tl-head-col {
    border-left: 1px solid #252b34;
  }

  .tl-head-toggle {
    border: 1px solid #2f3742;
    background: #232934;
    color: #a7b4c7;
    font: inherit;
    text-transform: inherit;
    letter-spacing: inherit;
    padding: 3px 9px;
    border-radius: 5px;
    cursor: pointer;
    transition:
      background 0.15s ease,
      color 0.15s ease;
  }

  .tl-head-toggle:hover {
    background: #2e3643;
    color: #e9edf2;
  }

  .tl-body {
    position: relative;
  }

  /* Time ruler: labelled major ticks and short minor marks along the gutter's right edge. */
  .tl-gutter {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 56px;
    background: #0f1216;
    border-right: 1px solid #4a5466;
  }

  .tl-gutter.scrubbable {
    cursor: ns-resize;
    touch-action: none;
    user-select: none;
  }

  .tl-tick {
    position: absolute;
    right: 0;
    width: 12px;
    border-top: 1px solid #8a95a8;
  }

  .tl-tick.minor {
    width: 5px;
    border-top-color: #4f596b;
  }

  .tl-tick-label {
    position: absolute;
    right: 15px;
    top: 0;
    transform: translateY(-50%);
    color: #c3ccd9;
    font-size: 0.72em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  /* Across both columns at each labelled tick, behind the (opaque) subtitle blocks. */
  .tl-gridline {
    position: absolute;
    left: 56px;
    right: 0;
    border-top: 1px solid rgba(255, 255, 255, 0.07);
    pointer-events: none;
  }

  /* collapsed-gap marker (a deliberate break in the time axis), centered within the
     primary column to match .tl-lane.primary geometry */
  .tl-gap {
    position: absolute;
    left: 56px;
    width: calc((100% - 56px) * var(--primary-frac, 0.5));
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #8590a1;
    font-size: 0.72em;
    letter-spacing: 0.05em;
  }

  .tl-gap::before,
  .tl-gap::after {
    content: '';
    flex: 1;
    border-top: 1px dashed #465061;
    margin: 0 12px;
  }

  .tl-gap-label {
    background: #14171c;
    padding: 0 4px;
    font-variant-numeric: tabular-nums;
  }

  .tl-lane {
    position: absolute;
    top: 0;
    bottom: 0;
  }

  .tl-lane.primary {
    left: 56px;
    width: calc((100% - 56px) * var(--primary-frac, 0.5));
    border-right: 1px solid #3a4352;
  }

  .tl-lane.secondary {
    left: calc(56px + (100% - 56px) * var(--primary-frac, 0.5));
    right: 0;
  }

  /* Draggable boundary in the header row, sitting at the column split (aligned with the lane
     border below it). Spans the header height only. Hidden when secondary is collapsed. */
  .tl-divider {
    position: absolute;
    top: 0;
    bottom: 0;
    left: calc(56px + (100% - 56px) * var(--primary-frac, 0.5));
    width: 11px;
    transform: translateX(-50%);
    z-index: 7;
    cursor: col-resize;
    touch-action: none;
  }

  .tl-divider::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 50%;
    width: 2px;
    transform: translateX(-50%);
    background: transparent;
    transition: background 0.15s ease;
  }

  .tl-divider:hover::before,
  .tl-divider.dragging::before {
    background: #5a9aca;
  }

  .timeline.hide-secondary .tl-divider {
    display: none;
  }

  /* secondary column hidden: primary lane spans the full width */
  .timeline.hide-secondary .tl-head-col.secondary,
  .timeline.hide-secondary .tl-filter-col.secondary,
  .timeline.hide-secondary .tl-lane.secondary {
    display: none;
  }

  /* With the secondary col gone, drop the fixed calc width and let primary fill the row
     (otherwise the "+ Secondary" button is stranded mid-row at the old split). */
  .timeline.hide-secondary .tl-head-col.primary,
  .timeline.hide-secondary .tl-filter-col.primary {
    flex: 1 1 auto;
    width: auto;
  }

  .timeline.hide-secondary .tl-lane.primary,
  .timeline.hide-secondary .tl-gap {
    width: auto;
    right: 0;
    border-right: none;
  }

  .tl-block {
    position: absolute;
    left: 8px;
    right: 8px;
    /* time-proportional height as a variable so :hover can override it to fit the text */
    height: var(--tl-h);
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 7px 9px;
    border: 1px solid #3a4352;
    border-radius: 8px;
    background: #1f242d;
    cursor: pointer;
    overflow: hidden;
    transition:
      background 0.15s ease,
      border-color 0.15s ease,
      box-shadow 0.12s ease,
      opacity 0.12s ease,
      left 0.12s ease,
      width 0.12s ease;
  }

  /* Calendar-style overlap: --left/--width are fractions of the lane's inner width (the
     column was sized by its text amount). 16px = the 8px lane margins, 3px = inter-column gap.
     Setting left+width means base `right: 8px` is ignored. */
  .tl-block.cal {
    left: calc(8px + (100% - 16px) * var(--left, 0));
    width: calc((100% - 16px) * var(--width, 1) - 3px);
  }

  .tl-block.sel {
    /* opaque equivalent of rgba(90,154,202,0.15) over the #1f242d base; a translucent fill
       lets overlapping (absolutely-positioned) blocks show through and looks transparent */
    background: #24313f;
    border-color: #5a9aca;
  }

  .tl-block.sel::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 3px;
    background: #5a9aca;
  }

  .tl-block.secondary.sel {
    /* opaque equivalent of rgba(61,220,151,0.13) over the #1f242d base */
    background: #1f3835;
    border-color: #3ddc97;
  }

  .tl-block.secondary.sel::before {
    background: #3ddc97;
  }

  /* Secondary lines auto-included with the primary selection: a lighter, dashed version
     of the selected look, so they read as "will be used" without being clicked. */
  .tl-block.secondary.auto {
    border-style: dashed;
    border-color: #3ddc97;
  }

  /* Chip-hover preview: matching blocks light up, the rest of that track recedes. Placed
     after .sel so the highlight ring wins over the selection ring while previewing. */
  .tl-block.hl {
    border-color: #aeb9c9;
    box-shadow:
      0 0 0 2px rgba(174, 185, 201, 0.45),
      0 4px 16px rgba(0, 0, 0, 0.5);
    z-index: 4;
  }
  .tl-block.dim {
    opacity: 0.3;
  }

  /* On hover the block grows to show its full text (and overlays neighbours below). Placed
     after the .sel rules so the opaque background wins; selection stays shown via the border
     and the left accent bar. */
  .tl-block:hover {
    height: auto;
    min-height: var(--tl-h);
    overflow: visible;
    z-index: 5;
    background: #262d38;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
  }

  /* Hovering a calendar-column block expands it to the full lane width and to the front, so a
     narrow overlap column is comfortably readable. Higher specificity than .tl-block.cal. */
  .tl-block.cal:hover {
    left: 8px;
    right: 8px;
    width: auto;
    z-index: 6;
  }

  .tl-text {
    flex: 1 1 auto;
    min-width: 0;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .tl-block.secondary .tl-text {
    color: #d3dbe7;
  }

  .tl-actions {
    display: none;
    flex: none;
    gap: 2px;
  }

  .tl-block:hover .tl-actions,
  .tl-block.sel .tl-actions {
    display: flex;
  }

  .icon-btn.compact {
    width: 26px;
    height: 26px;
    padding: 4px;
    border-radius: 6px;
  }

  .icon-btn.compact svg {
    width: 16px;
    height: 16px;
  }

  .icon-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .icon-btn {
    width: 40px;
    height: 40px;
    padding: 8px;
    background: transparent;
    border: none;
    border-radius: 8px;
    color: #7b8696;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.15s ease;
  }

  .icon-btn:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #fff;
  }

  .icon-btn.active {
    color: #5a9aca;
  }

  .icon-btn.loading {
    opacity: 0.4;
    cursor: wait;
  }

  .icon-btn svg {
    width: 22px;
    height: 22px;
  }
</style>
