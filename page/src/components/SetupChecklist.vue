<script setup lang="ts">
  // Settings → Connection: live checks for everything the miner needs, each with a hint on
  // how to fix it when it fails.
  import { computed } from 'vue'
  import type { LatestRelease } from '../services/updates'
  import { compareVersions, RELEASES_URL } from '../services/updates'
  import type { ServerInfo } from '../types/server'

  const props = defineProps<{
    /** WebSocket status to the mpv server(s). */
    mpvStatus: string
    mpvPorts: number[]
    configuredPorts: number[]
    ankiStatus: 'untested' | 'testing' | 'connected' | 'error'
    ankiError: string | null
    serverInfo: ServerInfo | null
    pageVersion: string
    /** Note types Anki has; used to tell whether the bundled ones are installed. */
    modelNames: string[]
    bundledNoteTypes: string[]
    installingNoteTypes: boolean
    checkForUpdates: boolean
    latestRelease: LatestRelease | null
    updateError: string | null
    checkingUpdates: boolean
  }>()

  const emit = defineEmits<{
    testAnki: []
    installNoteTypes: []
    checkUpdates: []
  }>()

  type State = 'ok' | 'warn' | 'error' | 'pending' | 'off'

  interface Check {
    id: string
    title: string
    state: State
    detail: string
    /** Extra help shown under a failing check. */
    help?: string
  }

  const origin = typeof location !== 'undefined' ? location : null
  const openedFromDisk = origin?.protocol === 'file:'
  const servedByMpv = !!origin && origin.protocol === 'http:' && origin.hostname === '127.0.0.1'
  const pageUrlHint = computed(() => `http://127.0.0.1:${props.mpvPorts[0] ?? 61777}/`)

  const noteTypesMissing = computed(() =>
    props.bundledNoteTypes.filter((name) => !props.modelNames.includes(name)),
  )

  const updateAvailable = computed(
    () =>
      !!props.latestRelease && compareVersions(props.latestRelease.version, props.pageVersion) > 0,
  )

  const checks = computed<Check[]>(() => {
    const list: Check[] = []

    // mpv
    if (props.mpvStatus === 'connected') {
      list.push({
        id: 'mpv',
        title: 'mpv',
        state: 'ok',
        detail: `Connected on port ${props.mpvPorts.join(', ')}`,
      })
    } else {
      list.push({
        id: 'mpv',
        title: 'mpv',
        state: 'warn',
        detail: 'Not connected',
        help:
          'Open a video in mpv; the server starts with it (Ctrl+a in mpv restarts it). ' +
          `The page looks on ports ${props.configuredPorts.join(', ')}, which must match ` +
          '"ports" in script-opts/mpv-subtitleminer.conf.',
      })
    }

    // AnkiConnect
    if (props.ankiStatus === 'connected') {
      list.push({ id: 'anki', title: 'AnkiConnect', state: 'ok', detail: 'Connected' })
    } else if (props.ankiStatus === 'error') {
      let help =
        'Check that Anki is running and the AnkiConnect add-on (code 2055492159) is installed.'
      if (openedFromDisk) {
        help +=
          ' This page was opened from disk, which AnkiConnect blocks by default. Press Ctrl+o ' +
          `in mpv to open it from ${pageUrlHint.value} instead (no AnkiConnect changes needed), ` +
          'or add "null" to webCorsOriginList in AnkiConnect\'s config.'
      } else if (!servedByMpv && origin) {
        help +=
          ` AnkiConnect may be blocking this address (${origin.origin}). Open the page from ` +
          `${pageUrlHint.value} (Ctrl+o in mpv), or add "${origin.origin}" to ` +
          "webCorsOriginList in AnkiConnect's config."
      }
      list.push({
        id: 'anki',
        title: 'AnkiConnect',
        state: 'error',
        detail: props.ankiError ?? 'Not reachable',
        help,
      })
    } else {
      list.push({
        id: 'anki',
        title: 'AnkiConnect',
        state: 'pending',
        detail: props.ankiStatus === 'testing' ? 'Checking…' : 'Not checked yet',
      })
    }

    // ffmpeg (reported by the server)
    if (!props.serverInfo) {
      list.push({
        id: 'ffmpeg',
        title: 'ffmpeg',
        state: 'pending',
        detail: 'Checked once mpv is connected',
      })
    } else if (props.serverInfo.ffmpegFound) {
      list.push({
        id: 'ffmpeg',
        title: 'ffmpeg',
        state: 'ok',
        detail: props.serverInfo.ffmpegVersion
          ? `Found (${props.serverInfo.ffmpegVersion})`
          : 'Found',
      })
    } else {
      list.push({
        id: 'ffmpeg',
        title: 'ffmpeg',
        state: 'error',
        detail: 'Not found: screenshots and audio won’t work',
        help:
          'Install ffmpeg so it is on your PATH, or put ffmpeg (ffmpeg.exe on Windows) in ' +
          'the mpv folder next to mpv-subtitleminer, then restart mpv.',
      })
    }

    // Page vs server version
    if (!props.serverInfo) {
      list.push({
        id: 'version',
        title: 'Versions',
        state: 'pending',
        detail: `Page v${props.pageVersion}; server checked once mpv is connected`,
      })
    } else if (props.serverInfo.version === props.pageVersion) {
      list.push({
        id: 'version',
        title: 'Versions',
        state: 'ok',
        detail: `Page and server are both v${props.pageVersion}`,
      })
    } else {
      list.push({
        id: 'version',
        title: 'Versions',
        state: 'warn',
        detail: `Page v${props.pageVersion}, server v${props.serverInfo.version}`,
        help:
          'The page and the server come from different releases, so some features may not ' +
          'work. Install both from the same release.',
      })
    }

    // Updates
    if (!props.checkForUpdates) {
      list.push({ id: 'updates', title: 'Updates', state: 'off', detail: 'Update check is off' })
    } else if (props.checkingUpdates) {
      list.push({ id: 'updates', title: 'Updates', state: 'pending', detail: 'Checking…' })
    } else if (props.updateError) {
      list.push({
        id: 'updates',
        title: 'Updates',
        state: 'off',
        detail: `Couldn’t check (${props.updateError})`,
      })
    } else if (updateAvailable.value && props.latestRelease) {
      list.push({
        id: 'updates',
        title: 'Updates',
        state: 'warn',
        detail: `v${props.latestRelease.version} is available (you have v${props.pageVersion})`,
      })
    } else {
      list.push({
        id: 'updates',
        title: 'Updates',
        state: 'ok',
        detail: props.latestRelease ? 'Up to date' : 'No releases published yet',
      })
    }

    // Bundled note types (optional)
    if (props.ankiStatus !== 'connected') {
      list.push({
        id: 'notetypes',
        title: 'Subminer note types',
        state: 'off',
        detail: 'Optional; needs AnkiConnect',
      })
    } else if (noteTypesMissing.value.length === 0) {
      list.push({ id: 'notetypes', title: 'Subminer note types', state: 'ok', detail: 'Installed' })
    } else {
      list.push({
        id: 'notetypes',
        title: 'Subminer note types',
        state: 'off',
        detail: `Optional; not installed: ${noteTypesMissing.value.join(', ')}`,
      })
    }

    return list
  })

  const icon: Record<State, string> = { ok: '✓', warn: '!', error: '✗', pending: '…', off: '–' }
</script>

<template>
  <ul class="checklist">
    <li v-for="check in checks" :key="check.id" class="check" :data-state="check.state">
      <span class="check-icon" aria-hidden="true">{{ icon[check.state] }}</span>
      <div class="check-body">
        <div class="check-line">
          <span class="check-title">{{ check.title }}</span>
          <span class="check-detail">{{ check.detail }}</span>
          <button
            v-if="check.id === 'anki' && check.state !== 'ok'"
            class="mini-btn"
            type="button"
            :disabled="ankiStatus === 'testing'"
            @click="emit('testAnki')"
          >
            Retry
          </button>
          <a
            v-if="check.id === 'updates' && updateAvailable && latestRelease"
            class="mini-btn primary"
            :href="latestRelease.url"
            target="_blank"
            rel="noopener noreferrer"
            >Release notes</a
          >
          <button
            v-else-if="check.id === 'updates' && checkForUpdates && !checkingUpdates"
            class="mini-btn"
            type="button"
            @click="emit('checkUpdates')"
          >
            Check now
          </button>
          <button
            v-if="check.id === 'notetypes' && ankiStatus === 'connected'"
            class="mini-btn"
            type="button"
            :disabled="installingNoteTypes"
            :title="
              noteTypesMissing.length === 0
                ? 'Update their card templates and styling to the bundled versions'
                : 'Create Subminer Word and Subminer Sentence in Anki'
            "
            @click="emit('installNoteTypes')"
          >
            {{
              installingNoteTypes ? 'Installing…' : noteTypesMissing.length ? 'Install' : 'Update'
            }}
          </button>
        </div>
        <p v-if="check.help" class="check-help">{{ check.help }}</p>
      </div>
    </li>
  </ul>
  <p class="checklist-foot">
    Page v{{ pageVersion }} ·
    <a :href="RELEASES_URL" target="_blank" rel="noopener noreferrer">Releases</a>
  </p>
</template>

<style scoped>
  .checklist {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .check {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    padding: 8px 10px;
    border-radius: 6px;
    background: #141920;
    border: 1px solid #1f252d;
  }

  .check-icon {
    flex: none;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 0.75em;
    font-weight: 700;
    background: #1c222c;
    color: #7e8898;
  }

  .check[data-state='ok'] .check-icon {
    background: rgba(61, 220, 151, 0.15);
    color: #3ddc97;
  }

  .check[data-state='warn'] .check-icon {
    background: rgba(245, 180, 60, 0.15);
    color: #f5b43c;
  }

  .check[data-state='error'] .check-icon {
    background: rgba(239, 68, 68, 0.15);
    color: #ef4444;
  }

  .check[data-state='error'] {
    border-color: rgba(239, 68, 68, 0.35);
  }

  .check[data-state='warn'] {
    border-color: rgba(245, 180, 60, 0.3);
  }

  .check-body {
    flex: 1;
    min-width: 0;
  }

  .check-line {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    min-height: 20px;
  }

  .check-title {
    color: #cfd7e3;
    font-weight: 600;
    min-width: 9.5em;
  }

  .check-detail {
    color: #aeb6c5;
    flex: 1;
    min-width: 12em;
    overflow-wrap: anywhere;
  }

  .check-help {
    margin: 6px 0 0;
    color: #8a95a8;
    font-size: 0.88em;
    line-height: 1.45;
  }

  .checklist-foot {
    margin: 4px 0 0;
    color: #7e8898;
    font-size: 0.85em;
  }

  .checklist-foot a {
    color: #8ab4f8;
  }

  .mini-btn {
    border: 1px solid #2f3846;
    background: #232934;
    color: #e9edf2;
    padding: 3px 9px;
    border-radius: 5px;
    font-size: 0.85em;
    cursor: pointer;
    text-decoration: none;
    white-space: nowrap;
  }

  .mini-btn:hover:not(:disabled) {
    background: #2e3643;
  }

  .mini-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .mini-btn.primary {
    background: #2d5a3d;
    border-color: #3b6f4e;
  }
</style>
