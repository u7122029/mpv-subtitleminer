<script setup lang="ts">
  // Settings → Connection: live checks for everything the miner needs, each with a hint on
  // how to fix it when it fails.
  import { computed } from 'vue'
  import type { LatestRelease, UpdatePhase } from '../services/updates'
  import { compareVersions, INSTALL_DOCS_URL, RELEASES_URL } from '../services/updates'
  import type { ServerInfo } from '../types/server'
  import { styleLabel, type InstalledStyle } from '../services/noteTypes'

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
    installedStyleVersions: Record<string, InstalledStyle>
    /** Card style version this page would install. */
    bundledStyleVersion: number
    installingNoteTypes: boolean
    checkForUpdates: boolean
    latestRelease: LatestRelease | null
    updateError: string | null
    checkingUpdates: boolean
    /** The older of the page's and the server's versions. */
    installedVersion: string
    updatePhase: UpdatePhase
    updateMessage: string | null
  }>()

  const emit = defineEmits<{
    testAnki: []
    installNoteTypes: []
    checkUpdates: []
    update: []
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

  const needsRepair = computed(() =>
    Object.values(props.installedStyleVersions).includes('partial'),
  )
  const noteTypesOutdated = computed(() =>
    Object.entries(props.installedStyleVersions)
      .filter(([, version]) => typeof version !== 'number' || version < props.bundledStyleVersion)
      .map(([name, version]) => `${name} · ${styleLabel(version)}`),
  )

  const updateAvailable = computed(
    () =>
      !!props.latestRelease &&
      compareVersions(props.latestRelease.version, props.installedVersion) > 0,
  )
  const canUpdate = computed(() => !!props.serverInfo?.canUpdate)
  const updating = computed(
    () => props.updatePhase === 'running' || props.updatePhase === 'restarting',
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
          ' The subtitle server blocks pages opened from disk. Press Ctrl+o ' +
          `in mpv to open the page from ${pageUrlHint.value}.`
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
    if (props.updatePhase === 'running') {
      list.push({
        id: 'updates',
        title: 'Updates',
        state: 'pending',
        detail: `Installing v${props.latestRelease?.version ?? '?'}…`,
      })
    } else if (props.updatePhase === 'restarting') {
      list.push({
        id: 'updates',
        title: 'Updates',
        state: 'pending',
        detail: 'Installed; restarting the server…',
      })
    } else if (props.updatePhase === 'restart-mpv' || props.serverInfo?.restartMpv) {
      list.push({
        id: 'updates',
        title: 'Updates',
        state: 'warn',
        detail: 'Installed; restart mpv to finish',
        help:
          'mpv is still running the script from the older version. Until you close mpv and open ' +
          'it again, its new keys and the track menus on this page won’t work.',
      })
    } else if (!props.checkForUpdates) {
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
        detail: `v${props.latestRelease.version} is available (you have v${props.installedVersion})`,
        help:
          props.updatePhase === 'error'
            ? `The update failed: ${props.updateMessage ?? 'unknown error'}`
            : canUpdate.value
              ? undefined
              : props.serverInfo
                ? "This server can't update itself (it's older than v0.4.0, or wasn't set up " +
                  'with the installer). Run the installer once more to update; after that, ' +
                  'this button does it.'
                : 'Connect to mpv to update from here.',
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
    } else if (noteTypesOutdated.value.length > 0) {
      list.push({
        id: 'notetypes',
        title: 'Subminer note types',
        state: 'warn',
        detail: [
          ...noteTypesOutdated.value,
          ...noteTypesMissing.value.map((n) => n + ' · missing'),
        ].join(', '),
        help: 'Review the affected templates, missing fields and audio conversions before confirming.',
      })
    } else if (noteTypesMissing.value.length === 0) {
      const versions = [...new Set(Object.values(props.installedStyleVersions))]
      list.push({
        id: 'notetypes',
        title: 'Subminer note types',
        state: 'ok',
        detail:
          versions.length === 1 && versions[0] !== null
            ? `Installed · card style v${versions[0]}`
            : 'Installed',
      })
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
          <template v-if="check.id === 'updates'">
            <button
              v-if="updateAvailable && latestRelease && canUpdate"
              class="mini-btn primary"
              type="button"
              :disabled="updating"
              title="Downloads and installs the new release, then restarts the server"
              @click="emit('update')"
            >
              {{ updating ? 'Updating…' : `Update to v${latestRelease.version}` }}
            </button>
            <a
              v-else-if="updateAvailable && latestRelease && !updating"
              class="mini-btn primary"
              :href="INSTALL_DOCS_URL"
              target="_blank"
              rel="noopener noreferrer"
              >How to update</a
            >
            <a
              v-if="updateAvailable && latestRelease"
              class="mini-btn"
              :href="latestRelease.url"
              target="_blank"
              rel="noopener noreferrer"
              >Release notes</a
            >
            <button
              v-if="checkForUpdates && !checkingUpdates && !updating"
              class="mini-btn"
              type="button"
              @click="emit('checkUpdates')"
            >
              Check now
            </button>
          </template>
          <button
            v-if="check.id === 'notetypes' && ankiStatus === 'connected'"
            class="mini-btn"
            type="button"
            :disabled="installingNoteTypes"
            :title="
              noteTypesMissing.length === 0
                ? `Update their card templates and styling to card style v${bundledStyleVersion}`
                : 'Create Subminer Word and Subminer Sentence in Anki'
            "
            @click="emit('installNoteTypes')"
          >
            {{
              installingNoteTypes
                ? 'Installing…'
                : needsRepair
                  ? 'Repair style'
                  : noteTypesMissing.length
                    ? 'Install'
                    : 'Update'
            }}
          </button>
        </div>
        <p v-if="check.help" class="check-help">{{ check.help }}</p>
      </div>
    </li>
  </ul>
  <p class="checklist-foot">
    Page v{{ pageVersion }} ·
    <span
      :class="{ 'version-mismatch': serverInfo && serverInfo.version !== pageVersion }"
      :title="serverInfo ? '' : 'Shown once the page is connected to mpv'"
      >Server {{ serverInfo ? `v${serverInfo.version}` : 'not connected' }}</span
    >
    ·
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

  .version-mismatch {
    color: #c9a054;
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
