# Build and test locally

Use [stable Rust](https://rustup.rs/) with edition 2024 support and [Node.js](https://nodejs.org/) 22.12 or newer for the page build. Use Node 26 to match the CI tests. Run these commands from the repository root. In Windows PowerShell, use `npm.cmd` if the npm PowerShell shim cannot run.

## Build

```sh
cargo build --release --locked
npm --prefix page ci
npm --prefix page run build
```

The server lands in `target/release/` and the Vue build produces a self-contained `page/dist/index.html`. Both take their version from `Cargo.toml`. The page reads templates from the sibling `anki/` directory during the build.

## Try a local build

Use `./install.sh --local` on Linux or macOS, or `.\install.ps1 -Local` in PowerShell. These commands replace the installed application files in the chosen [mpv configuration folder](installation.md#find-the-configuration-folder). Restart mpv, open a subtitled file, press **Ctrl+o** and check **Settings → Connection → Versions**.

For page development with an existing local server, run `npm --prefix page run dev -- --host 127.0.0.1`. Open the local HTTP address printed by Vite. Click **Connect** to find running players. The development port uses separate browser settings and offline storage. Opening the built HTML directly from disk is unsupported.

## Run checks

```sh
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
npm --prefix page run lint
npm --prefix page run format
node --test page/tests/*.test.mjs
node anki/test-note-types-core.mjs
```

After building the page, run `node page/tests/browser.mjs`. It launches a headless browser in a temporary profile and uses simulated WebSocket and AnkiConnect responses. It covers duplicate warnings, queued media across reloads, replay conflicts, lost replies, preview settings, card styling, saving settings and the style filter. Set `CHROME_PATH` to your browser executable if the default Edge path on Windows or `google-chrome` elsewhere is unavailable.

Server tests share stand-ins from [`src/testing.rs`](../src/testing.rs): subtitle builders, a fake mpv on an in-memory IPC connection that answers screenshots, and a fake ffmpeg that runs the test binary as a child process. Page tests use the [in-memory note store](../page/tests/fakes/memoryNoteStore.mjs) in place of AnkiConnect. [Upgrade tests](../page/tests/upgrades.test.mjs) load settings and drafts saved by earlier releases from [`page/tests/fixtures`](../page/tests/fixtures). Add a fixture whenever a release changes either shape, and keep old fixtures unchanged.

`node page/tests/measure.mjs` reports scrolling frame times at the full timeline window, time from clicking a screenshot button to its preview, and heap and live object URLs after repeated selection changes. It's for comparing a change against `master` by hand, not a pass/fail test.

## Find the implementation

| Area | Starting point |
| --- | --- |
| Player startup, shortcuts and language selection | [mpv script](../mpv/mpv-subtitleminer.lua) |
| mpv observation and playback | [Player](../src/event_loop/player.rs) |
| Subtitle history, replay and de-duplication | [History](../src/event_loop/history.rs) |
| Page connections and requests | [Client](../src/event_loop/client.rs), [message types](../src/event_loop/protocol.rs) and [examples](../protocol/messages.json) |
| Media queueing and priorities | [Media dispatch](../src/event_loop/media_dispatch.rs) and [scheduler](../src/event_loop/scheduler.rs) |
| Page media cache, object URLs and prefetch sharing | [Media store](../page/src/composables/useMediaStore.ts) and [requests](../page/src/composables/useMediaRequests.ts) |
| Audio and image generation | [ffmpeg requests](../src/media.rs) and [mpv capture](../src/mpv_capture.rs) |
| Page wiring, selection bar and server messages | [Vue app](../page/src/App.vue) |
| Timeline layout, ruler and scrubbing | [Timeline](../page/src/components/SubtitleTimeline.vue) and [layout](../page/src/utils/timelineLayout.ts) |
| Selection and translation matching | [Selection](../page/src/composables/useSelection.ts) and [rules](../page/src/utils/selection.ts) |
| Players, history and reconnects | [Player sessions](../page/src/composables/usePlayerSessions.ts) |
| Settings and field mapping | [Settings page](../page/src/components/SettingsPage.vue), [saved settings and their versions](../page/src/services/settings.ts) and [field guesses](../page/src/utils/fieldMapping.ts) |
| Writing cards | [Write path](../page/src/services/mining.ts) and [word-card rules](../page/src/utils/wordCard.ts) |
| Mining a whole episode | [Transcript](../src/event_loop/transcript.rs) on the server, [search and add](../page/src/composables/useEpisodeMining.ts), [card rules](../page/src/utils/episode.ts), [Yomitan API](../page/src/services/yomitan.ts), [AI picks](../page/src/services/aiHighlights.ts), [AI word check](../page/src/services/aiWordCheck.ts), [chat export](../page/src/services/chatExport.ts) and the [services that make them](../page/src/services/aiProviders.ts) |
| Undo, duplicate markers and offline replay | [Mining](../page/src/composables/useMining.ts), [markers](../page/src/composables/useMined.ts) and [queue](../page/src/composables/useOfflineQueue.ts) with [draft versions](../page/src/services/drafts.ts) |
| Bundled note templates and CSS | [Note type guide](../anki/README.md#card-style-version) |

[All guides](../README.md#documentation) · [Troubleshooting](troubleshooting.md) · [FAQ](faq.md)
