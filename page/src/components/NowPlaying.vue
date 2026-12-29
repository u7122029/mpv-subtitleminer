<script setup lang="ts">
  // The video and subtitle tracks mpv has loaded, so it's clear the page is following the
  // right file. Long names are cut in the middle (keeping the end, which usually holds the
  // episode number and extension); the full name is in the tooltip.
  import { computed } from 'vue'
  import type { LoadedTrack } from '../types/server'
  import type { SubtitleTrack } from '../types/subtitles'
  import { trackOptionLabel } from '../utils/trackLabel'

  const props = defineProps<{
    /** mpv's `path` (a file path or URL), or null when nothing is loaded. */
    mediaPath: string | null
    primary: LoadedTrack | null
    secondary: LoadedTrack | null
    /** The server reported its tracks (servers before v0.5.0 don't). */
    tracksKnown: boolean
    /** Every subtitle track of the file; null if the server doesn't list them. */
    available: LoadedTrack[] | null
    /** The mpv script is from before an update and can't change tracks for the page. */
    restartMpv: boolean
  }>()
  const emit = defineEmits<{ (e: 'choose', slot: SubtitleTrack, id: number | null): void }>()

  const menus = computed(() =>
    props.available?.length
      ? [
          { slot: 'primary' as const, name: 'Subtitles', current: props.primary },
          { slot: 'secondary' as const, name: 'Secondary', current: props.secondary },
        ]
      : null,
  )

  function optionLabel(track: LoadedTrack, slot: SubtitleTrack): string {
    const other = slot === 'primary' ? props.secondary : props.primary
    const swaps = other !== null && other.id === track.id
    return trackOptionLabel(track) + (swaps ? ' (swap)' : '')
  }

  function onChoose(event: Event, slot: SubtitleTrack, current: LoadedTrack | null) {
    const select = event.target as HTMLSelectElement
    const id = select.value === '' ? null : Number(select.value)
    // Show what mpv has until it reports the change, in case it doesn't happen.
    select.value = String(current?.id ?? '')
    emit('choose', slot, id)
  }

  // Characters kept whole at the end of a long name.
  const TAIL = 16

  interface Label {
    head: string
    tail: string
    /** Small note after the name, e.g. "embedded · ja". */
    note: string
    full: string
  }

  function baseName(path: string): string {
    const clean = path.replace(/[?#].*$/, '').replace(/[\\/]+$/, '')
    const name = clean.split(/[\\/]/).pop() || path
    try {
      return decodeURIComponent(name)
    } catch {
      return name
    }
  }

  function split(name: string): Pick<Label, 'head' | 'tail'> {
    // Short names stay whole; long ones keep their last TAIL characters unshrinkable.
    if (name.length <= TAIL * 2) return { head: name, tail: '' }
    return { head: name.slice(0, -TAIL), tail: name.slice(-TAIL) }
  }

  function trackLabel(track: LoadedTrack | null): Label | null {
    if (!track) return null
    if (track.external && track.file) {
      const name = baseName(track.file)
      return { ...split(name), note: track.lang ?? '', full: track.file }
    }
    const name = track.title ?? track.lang ?? `Track ${track.id ?? '?'}`
    const note = ['embedded', track.title ? track.lang : null].filter(Boolean).join(' · ')
    const full = [name, track.lang, track.codec, `track ${track.id ?? '?'}`]
      .filter(Boolean)
      .join(' · ')
    return { ...split(name), note, full: `${full} (embedded in the video)` }
  }

  const video = computed<Label | null>(() => {
    if (!props.mediaPath) return null
    return { ...split(baseName(props.mediaPath)), note: '', full: props.mediaPath }
  })
  const primaryLabel = computed(() => trackLabel(props.primary))
  const secondaryLabel = computed(() => trackLabel(props.secondary))
</script>

<template>
  <div class="now-playing">
    <div class="np-item np-video" :title="video?.full ?? 'mpv has no video loaded'">
      <span class="np-key">Video</span>
      <span v-if="video" class="np-name">
        <span class="np-head">{{ video.head }}</span><span v-if="video.tail" class="np-tail">{{
          video.tail
        }}</span>
      </span>
      <span v-else class="np-none">None loaded</span>
    </div>

    <template v-if="menus">
      <label
        v-for="menu in menus"
        :key="menu.slot"
        class="np-item"
        :title="
          restartMpv
            ? 'Restart mpv to finish updating, then you can change tracks here'
            : (trackLabel(menu.current)?.full ?? `No ${menu.slot} subtitle track selected`)
        "
      >
        <span class="np-key">{{ menu.name }}</span>
        <select
          class="np-select"
          :disabled="restartMpv"
          :value="menu.current?.id ?? ''"
          @change="onChoose($event, menu.slot, menu.current)"
        >
          <option value="">None</option>
          <option v-for="track in available" :key="track.id ?? 0" :value="track.id">
            {{ optionLabel(track, menu.slot) }}
          </option>
        </select>
      </label>
    </template>

    <div
      v-else-if="tracksKnown"
      class="np-item"
      :title="primaryLabel?.full ?? 'No primary subtitle track selected'"
    >
      <span class="np-key">Subtitles</span>
      <span v-if="primaryLabel" class="np-name">
        <span class="np-head">{{ primaryLabel.head }}</span><span
          v-if="primaryLabel.tail"
          class="np-tail"
          >{{ primaryLabel.tail }}</span
        >
      </span>
      <span v-else class="np-none">None</span>
      <span v-if="primaryLabel?.note" class="np-note">{{ primaryLabel.note }}</span>
    </div>

    <div v-if="!menus && secondaryLabel" class="np-item" :title="secondaryLabel.full">
      <span class="np-key">Secondary</span>
      <span class="np-name">
        <span class="np-head">{{ secondaryLabel.head }}</span><span
          v-if="secondaryLabel.tail"
          class="np-tail"
          >{{ secondaryLabel.tail }}</span
        >
      </span>
      <span v-if="secondaryLabel.note" class="np-note">{{ secondaryLabel.note }}</span>
    </div>
  </div>
</template>

<style scoped>
  .now-playing {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 18px;
    min-width: 0;
    font-size: 0.85em;
    color: #cfd7e3;
  }

  .np-item {
    display: flex;
    align-items: baseline;
    gap: 6px;
    /* Equal shares of the row, each capped at its natural width (short names stay whole and
       hand their spare room to the long ones). Below the minimum, items wrap to a new line
       instead of squeezing; overflow is clipped so nothing can overlap its neighbour. */
    flex: 1 1 0;
    min-width: min(18em, 100%);
    max-width: max-content;
    overflow: hidden;
  }

  .np-key {
    flex-shrink: 0;
    color: #7c8aa1;
    font-size: 0.85em;
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }

  .np-name {
    display: flex;
    min-width: 0;
    white-space: nowrap;
  }

  .np-head {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .np-tail {
    flex-shrink: 0;
  }

  .np-note {
    flex-shrink: 0;
    color: #7c8aa1;
    white-space: nowrap;
  }

  .np-select {
    min-width: 0;
    max-width: 24em;
    padding: 3px 6px;
    border: 1px solid #2f3742;
    border-radius: 6px;
    background: #232934;
    color: #e9edf2;
    font: inherit;
    text-overflow: ellipsis;
    cursor: pointer;
  }

  .np-select:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }

  .np-none {
    color: #7c8aa1;
    font-style: italic;
  }

  @media (max-width: 640px) {
    .now-playing {
      flex-direction: column;
      align-items: stretch;
    }
  }
</style>
