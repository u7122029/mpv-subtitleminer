# mpv-subtitleminer architecture

This guide describes the system at `c776031` (v0.9.0 with the updated documentation) and proposes six phases of work. Phases 1 and 2 and the server split in phase 3 are candidates for v0.10.0. The checkboxes track proposed changes. Mark a task complete when its tests pass and add a link to the merged pull request. Work that is not justified yet is listed under [Deferred until needed](#deferred-until-needed).

## How a subtitle becomes a card

```mermaid
flowchart LR
    P[mpv and Lua] <-->|IPC| S[Rust server]
    S -->|Serves the page| B[Vue in the browser]
    S <-->|WebSocket| B
    S -->|Extract clips and images| F[ffmpeg]
    B <-->|AnkiConnect| A[Anki]
    B <-->|Drafts and media| Q[(IndexedDB)]
```

1. The [Lua script](mpv/mpv-subtitleminer.lua) starts a local server for the player. The [server](src/event_loop/mod.rs) observes mpv over IPC, stores up to 5,000 subtitle events and replays up to 200 lines to the page. Playback updates are throttled to 100 ms.
2. The [page](page/src/App.vue) can connect to multiple players. It matches translations, tracks selections and builds a draft for a new sentence card or an edit to a word card. The mpv shortcut also routes through the page.
3. The [media store](page/src/composables/useMediaStore.ts) requests screenshots and audio, shares one request among everyone who wants the same clip, and owns the cached blobs and their object URLs. The server [plans each job](src/media.rs) without side effects, then [captures the frame in mpv](src/mpv_capture.rs) or runs ffmpeg. Its [scheduler](src/event_loop/scheduler.rs) runs two jobs at once, sends first, then previews, then at most one prefetch, and raises a prefetch when a send needs it. Outstanding work is limited to 16 requests.
4. The page checks for duplicates, uploads media and writes through [AnkiConnect](page/src/services/ankiConnect.ts). For edits it rechecks the destination before writing. The [offline queue](page/src/composables/useOfflineQueue.ts) preserves drafts and media across reloads. A lost reply can leave the outcome unknown.
5. [Saved settings](page/src/services/settings.ts) and [queued drafts](page/src/services/drafts.ts) each carry a version and are upgraded step by step when loaded. A release that finds settings from a newer one uses what it can and keeps a copy, which that newer release offers to restore. A draft from a newer release stays queued for review.

6. [Mining an episode](page/src/composables/useEpisodeMining.ts) skips the timeline. The server [reads the whole subtitle track](src/event_loop/transcript.rs) with ffmpeg and gives its lines ids of their own, so the usual media requests work on them. The page splits the lines with the Yomitan API, drops words Anki already has and adds the rest as new notes. A run holds the same lock as other writes. It doesn't use the offline queue: cards that weren't added stay listed, and Anki's duplicate check makes trying again safe.

## Design decisions

| Decision | Reason | Revisit when |
| --- | --- | --- |
| Keep one local Rust server per player and a self-contained Vue page. | This preserves the current installation and isolates player lifetimes. | A feature needs coordination across players that the page cannot provide. |
| Keep Anki writes in the page. | The page already owns confirmation, field mappings, duplicate checks and offline storage. | Mining must work with every browser tab closed. |
| Use the Yomitan API to split words and render fields. | Cards match the ones Yomitan makes, in any language it supports, without bundling a dictionary. | Setting up the API stops people from using episode mining. |
| Keep AI optional, called from the page with the user's own key or their own llama.cpp server. | Dictionaries find set phrases for free. Judging context needs a model, which costs money and sends subtitles away, or needs a capable computer. | Small local models are good enough to be the default. |
| Use composables and explicit dependencies first. | State ownership can be tested without a new framework dependency. | Several independent views need the same long-lived state and lifecycle. |
| Keep bounded history and media work. | Hovering, scrubbing and long sessions should have predictable costs. | Measurements show that a particular limit hurts normal use. |
| Respect the runtime budget. | Mining is interactive and long sessions are common. No change may measurably increase idle CPU, retained memory after a long session or the time from hover to preview. | A feature's benefit clearly outweighs a measured cost and the trade-off is recorded here. |
| Prefer fewer moving parts. | This is a single-user local tool. The mpv script, page and server ship and upgrade together. | A deferred item's trigger occurs. |

## Roadmap

Start with selection in phase 1. It has observable inputs and outputs and can move without changing the wire protocol. Land each extraction separately. Capture current behavior before moving it and keep behavior changes in separate reviews.

### 1. Separate the page by responsibility

- [x] Move matching and selection pruning into pure functions and a `useSelection` composable. Keep the primary and secondary selections together. ([#36](https://github.com/u7122029/mpv-subtitleminer/pull/36))
- [x] Extract timeline layout, scrubbing, the ruler and subtitle blocks. Keep animation and pointer listeners with the component that disposes them. ([#36](https://github.com/u7122029/mpv-subtitleminer/pull/36))
- [x] Move settings sections and unsaved form state out of `App.vue`. Pass saved settings to consumers through a single interface. ([#36](https://github.com/u7122029/mpv-subtitleminer/pull/36))
- [x] Give each player session ownership of playback, tracks, history and pending requests. Keep cross-player selection policy in the page. Distinguish reconnecting to a session from finding a new server on the same port. ([#36](https://github.com/u7122029/mpv-subtitleminer/pull/36))

**Verify** overlapping lines, translation matching, pruning at the 200-line boundary, switching players and reconnecting during a preview. A late reply from an old session must never populate a new one.

### 2. Give every mining action one write path

The [mining composable](page/src/composables/useMining.ts) already handles coordination and undo. Draft preparation and commit logic still live in `App.vue`.

- [x] Capture an immutable snapshot of the selection, destination and settings that affect the write. Replace whole-object JSON comparisons with explicit checks of those fields. ([#36](https://github.com/u7122029/mpv-subtitleminer/pull/36))
- [x] Route page actions, mpv shortcuts and offline replay through the same validation and commit functions. Keep confirmation in the UI. A shortcut or replay that needs confirmation must pause for review. ([#36](https://github.com/u7122029/mpv-subtitleminer/pull/36))
- [x] Introduce a small interface for reading notes, uploading media and writing fields. Use an in-memory implementation in tests. ([#36](https://github.com/u7122029/mpv-subtitleminer/pull/36))
- [x] Distinguish cancellation, destination conflicts, failure before a write and unknown write outcomes. Record undo information and update mined markers after confirmed success. ([#36](https://github.com/u7122029/mpv-subtitleminer/pull/36))

**Verify** a destination edit during encoding stops the write, an unrelated appearance change leaves it valid, a newer selection survives completion and a lost reply cannot cause a second automatic write.

### 3. Separate server services

- [x] Split `src/event_loop.rs` into connection routing, player state, subtitle history, media dispatch and mining coordination. Start with history, whose replay and eviction behavior can be tested independently. ([#37](https://github.com/u7122029/mpv-subtitleminer/pull/37))
- [x] Check shared message fixtures in Rust and TypeScript, including malformed messages, range IDs, errors, cancellation and binary replies. ([#37](https://github.com/u7122029/mpv-subtitleminer/pull/37))

**Verify** a slow encoder leaves playback and subtitle delivery responsive, and lag recovery preserves order without duplicate lines.

### 4. Coordinate media work and measure timeline costs

- [x] Separate extraction planning from execution. Test capture eligibility, range bounds, padding and fallback to ffmpeg without starting a player. ([#38](https://github.com/u7122029/mpv-subtitleminer/pull/38))
- [x] Centralize scheduling around the existing limits. Prioritize mining, then explicit previews, then prefetch. ([#38](https://github.com/u7122029/mpv-subtitleminer/pull/38))
- [x] Share identical work across consumers. Include session, media, track, range and encoding options in the key. Cancel the underlying job only when the last consumer releases it. ([#38](https://github.com/u7122029/mpv-subtitleminer/pull/38))
- [x] Give one browser module ownership of cached blobs, object URLs and eviction. Measure scrolling and memory at the full timeline window before introducing virtualization. ([#38](https://github.com/u7122029/mpv-subtitleminer/pull/38))

**Verify** a cancelled hover cannot interrupt a send using the same clip. Manually record time to first preview and retained memory before and after repeated selection changes, and note the results in the pull request.

### 5. Make settings upgrades safe

- [x] Version settings and persisted drafts separately. Test upgrades from saved fixtures and preserve records from unknown newer versions for recovery. ([#40](https://github.com/u7122029/mpv-subtitleminer/pull/40))

**Verify** a draft saved by the previous release still loads, and a settings record from a newer version is kept rather than overwritten.

### 6. Build test fixtures as needed

- [x] Share deterministic subtitle, fake mpv, encoder and AnkiConnect fixtures across integration tests. Build these as earlier phases need them. ([#40](https://github.com/u7122029/mpv-subtitleminer/pull/40))

## Deferred until needed

These ideas are sound but add code, storage or UI for situations that are rare in a local single-user tool. Pick one up when its trigger occurs.

| Item | Cost | Trigger |
| --- | --- | --- |
| Protocol version and capability negotiation, with legacy JSON replies for older clients | Two code paths per message on both sides | The page, server or script can be upgraded independently, or a third-party client appears. |
| Generated TypeScript declarations for server events | Build tooling | The shared fixtures from phase 3 keep drifting out of sync. |
| Media and track identities that survive reconnects | Identity bookkeeping on the server and page | Users report lost previews or mined markers after reconnecting. |
| Deadlines for queued media work | Extra timers per job | The existing 60–220 second request deadlines prove insufficient. |
| Settings export and import across browser origins, and language profiles | Import validation, a preview UI and a stable format | Users ask to move settings between browsers or machines, or to switch between languages. |
| A durable record of write progress, with review for uncertain results | An IndexedDB write before and after every card, plus a review UI | Users report duplicate or missing cards after a reload or crash. |
| Preventing two tabs from submitting the same queued change | Cross-tab locking | Users report duplicate cards from multiple open tabs. |
| Correlated request IDs and redacted diagnostic exports | IDs throughout the protocol and an export UI | Bug reports regularly cannot be reproduced from a description and logs. |
| An automated benchmark suite and CI performance thresholds | Fixtures, CI time and noisy results | Manual measurements from phase 4 show regressions that are hard to catch. |

## Reviewing a change

Use the [build and test guide](docs/development.md) for local commands. Run the relevant unit tests for every extraction and the browser suite after rebuilding the page for changes that cross component or storage boundaries. For changes to the messages, test both sides against the same fixtures. Record any compatibility or migration decision here with the pull request that introduced it.
