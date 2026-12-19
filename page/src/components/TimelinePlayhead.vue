<script setup lang="ts">
  // Red line across the timeline at mpv's current playback position.
  //
  // The server reports the position about 10 times a second; between reports the line is
  // moved along at the playback speed so it glides instead of jumping. It animates itself
  // with requestAnimationFrame and reads the position through `timeNow`, so only this small
  // component re-renders each frame, not the whole timeline.
  import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
  import { usePageVisible } from '../composables/usePageVisible'
  import { formatTimestamp } from '../utils/time'

  const props = defineProps<{
    /** Current playback time in seconds (interpolated), or null when nothing is playing. */
    timeNow: () => number | null
    /** Maps a time to its vertical position on the timeline. */
    yFor: (t: number) => number
    /** Time range the timeline covers; outside it the line is pinned to the nearest edge. */
    start: number
    end: number
  }>()

  const top = ref<number | null>(null)
  const label = ref('')
  // -1 before the first subtitle, 1 after the last, 0 within the timeline.
  const beyond = ref<-1 | 0 | 1>(0)
  let frame = 0

  function update() {
    const t = props.timeNow()
    if (t === null) {
      top.value = null
    } else {
      const y = Math.round(props.yFor(t) * 2) / 2
      if (y !== top.value) top.value = y
      const side = t < props.start ? -1 : t > props.end ? 1 : 0
      if (side !== beyond.value) beyond.value = side
      const text = (side === -1 ? '↑ ' : side === 1 ? '↓ ' : '') + formatTimestamp(t)
      if (text !== label.value) label.value = text
    }
    frame = requestAnimationFrame(update)
  }

  function startLoop() {
    if (!frame) frame = requestAnimationFrame(update)
  }
  function stopLoop() {
    cancelAnimationFrame(frame)
    frame = 0
  }

  // Nothing to animate in a hidden tab; catch up as soon as it's shown again.
  const visible = usePageVisible()
  watch(visible, (shown) => (shown ? startLoop() : stopLoop()))
  onMounted(() => {
    if (visible.value) startLoop()
  })
  onBeforeUnmount(stopLoop)
</script>

<template>
  <div
    v-if="top !== null"
    class="playhead"
    :class="{ beyond: beyond !== 0 }"
    :style="{ transform: `translateY(${top}px)` }"
    :title="
      beyond === 1
        ? 'Playback is past the last subtitle shown'
        : beyond === -1
          ? 'Playback is before the first subtitle shown'
          : undefined
    "
  >
    <span class="playhead-label">{{ label }}</span>
  </div>
</template>

<style scoped>
  .playhead {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 0;
    border-top: 2px solid #ff4d4f;
    margin-top: -1px;
    /* Above subtitle blocks (incl. hovered ones), below the sticky column header. */
    z-index: 8;
    pointer-events: none;
    box-shadow: 0 0 6px rgba(255, 77, 79, 0.6);
    will-change: transform;
  }

  /* Playback is outside the subtitles shown: pinned to the edge, dashed and dimmer.
     Only the line is dimmed; the label stays opaque so the ruler doesn't show through. */
  .playhead.beyond {
    border-top-style: dashed;
    border-top-color: rgba(255, 77, 79, 0.7);
    box-shadow: none;
  }

  /* Current time in the gutter, on the line. */
  .playhead-label {
    position: absolute;
    left: 2px;
    top: 0;
    transform: translateY(-50%);
    padding: 1px 5px;
    border-radius: 4px;
    background: #ff4d4f;
    color: #fff;
    font-size: 0.72em;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 1.4;
    white-space: nowrap;
    /* The label shows the title tooltip and can be grabbed to scrub (handled by the
       timeline, which listens for pointerdown on it). */
    pointer-events: auto;
    cursor: ns-resize;
    touch-action: none;
    user-select: none;
  }
</style>
