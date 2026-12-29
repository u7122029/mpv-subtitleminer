# Changelog

User-facing changes by release, newest first. Dates are publication dates in UTC. See [installation and updates](docs/installation.md) for upgrade instructions.

## [v0.11.2](https://github.com/u7122029/mpv-subtitleminer/releases/tag/v0.11.2) · 2026-12-29

- **Pick lines to study** now only picks from sentences that are good to mine: complete, clear without having seen the scene, and showing how the phrase is used. It used to aim for 10 to 40 lines per episode, which let weak ones in.

## [v0.11.1](https://github.com/u7122029/mpv-subtitleminer/releases/tag/v0.11.1) · 2026-12-29

- After an update, the page now says **Restart mpv to finish updating** while mpv is still running the old script. Before, the update looked finished, but the track menus did nothing and **j** and mpv's subtitle button still skipped the secondary track.

## [v0.11.0](https://github.com/u7122029/mpv-subtitleminer/releases/tag/v0.11.0) · 2026-12-29

- [Mine a whole episode](docs/episode-mining.md). **Mine episode** reads the full subtitle track, finds the words and expressions you don't have in Anki, and adds the ones you keep to a new or existing deck. It needs the [Yomitan API](https://github.com/yomidevs/yomitan-api#installation).
- Optional [AI help](docs/episode-mining.md#ai-help) for episode mining can untick wrongly matched words, correct readings and pick lines worth studying. Use Claude, ChatGPT, Grok or a local llama.cpp model. To use a chat app without an API key, copy a prompt into it and paste the reply back.
- [Choose subtitle tracks on the page](docs/subtitle-configuration.md#switch-tracks) with the **Subtitles** and **Secondary** menus. Each column shows only lines from its current track.
- **j** and **J** in mpv now step through every subtitle track. mpv used to skip the one in use as the hidden secondary. **g s** and **g S** list the tracks. Keys set in your `input.conf` still win.
- Adding a study-language subtitle file after opening a video no longer leaves a signs and songs track as the translation.
- A line already on screen when the server connects now appears on the page.
- Settings and queued cards carry a version, so they are upgraded safely between releases. If you go back to an older release, your newer settings are kept and can be restored later.

## [v0.10.0](https://github.com/u7122029/mpv-subtitleminer/releases/tag/v0.10.0) · 2026-12-21

- Media for a card you are sending now goes ahead of background prefetching. A send that needs a clip already being prefetched moves it to the front of the queue instead of waiting.
- Prefetching runs one job at a time, so hover previews stay quick while the page prepares media in the background.
- New guides for [sentence mining](docs/sentence-mining.md), [word mining](docs/word-mining.md), [troubleshooting](docs/troubleshooting.md) and a [FAQ](docs/faq.md).
- Internal restructuring of the page and server, with no change to settings or saved data.

## [v0.9.0](https://github.com/u7122029/mpv-subtitleminer/releases/tag/v0.9.0) · 2026-12-19

- Press **Ctrl+m** in mpv to send the current line and translation to a word card. Use **Undo** or **Recent changes** to restore edited example fields.
- See which sentences you have already mined and confirm duplicates before adding them.
- [Queue cards and media offline](docs/offline-mining.md). The page retries eligible sends and asks you to review uncertain writes.
- Preview audio with optional loudness normalisation and adjustable fades. Capture the current mpv frame as a JPEG, with or without subtitles.
- Choose an accent colour, font size and front example visibility when installing the bundled card styles.
- Recover recent subtitles after a page reload. The page follows the correct player at startup and preserves the final seek and pause commands.
- Transfer media as binary data, limit the preview cache and prepare selected media while paused. Hidden tabs suspend polling and prefetching.

## [v0.8.0](https://github.com/u7122029/mpv-subtitleminer/releases/tag/v0.8.0) · 2026-12-18

- Keep subtitles and playback updates moving during media extraction. Range previews, audio padding and overlapping selections now use the intended clip.
- Report extraction failures before sending incomplete cards. Limit concurrent encoders and stop stalled jobs.
- Isolate player sessions and protect Anki edits against repeated sends, stale targets and misaligned examples.
- Show the installed card style version and review template updates and existing-note conversions before applying them.
- Restrict the server to local connections. Open the page from mpv with **Ctrl+o**. Installers stage replacements and roll back failed file updates.

## [v0.7.0](https://github.com/u7122029/mpv-subtitleminer/releases/tag/v0.7.0) · 2026-12-14

- Delete individual examples and highlight the target word in the first example.
- Deselect all lines at once and see a warning when a selection skips dialogue that the audio will include.

## [v0.6.0](https://github.com/u7122029/mpv-subtitleminer/releases/tag/v0.6.0) · 2026-12-13

- Inspect a word card’s examples and choose one to overwrite. The bundled word card gained collapsible example panes.

## [v0.5.0](https://github.com/u7122029/mpv-subtitleminer/releases/tag/v0.5.0) · 2026-12-13

- Show the loaded video, subtitle tracks and application version. The installer now shows download progress.

## [v0.4.0](https://github.com/u7122029/mpv-subtitleminer/releases/tag/v0.4.0) · 2026-12-13

- Update directly from the page. Users on earlier versions need to run the installer once to get this feature.

## [v0.3.0](https://github.com/u7122029/mpv-subtitleminer/releases/tag/v0.3.0) · 2026-12-13

- Open a target card in Anki’s browser from the picker and access bundled note type instructions from Settings.
- Improve installer error messages and avoid leaving installer variables in the caller’s PowerShell session.

## [v0.2.0](https://github.com/u7122029/mpv-subtitleminer/releases/tag/v0.2.0) · 2026-12-13

- First release of this fork. Install with one command, open the hosted page with **Ctrl+o** and check connections from Settings.
- Follow the playhead, drag the ruler to seek and control playback from the page. Automatically load a secondary subtitle track.
- Install bundled note types, preview cards, choose a target and collect multiple examples on a word card.

## Earlier upstream releases

The [original project’s published history](https://github.com/friedrich-de/mpv-subtitleminer/releases) starts at v0.1.2. There are no published tags for v0.1.0 or v0.1.1 in either repository.

| Version | Published | Highlights |
| --- | --- | --- |
| v0.1.9 | 2026-07-29 | Create standalone sentence cards with an optional source field. |
| v0.1.8 | 2026-07-29 | View dual subtitle tracks and overlapping dialogue, filter by style and name, clean text, configure tags and fetch audio and images concurrently. |
| v0.1.3–v0.1.7 | 2026-06-04 | These five tags share one commit. Changes since v0.1.2 include adjustable audio padding, media formats, advanced ffmpeg options and a maximum card age setting. |
| v0.1.2 | 2026-01-19 | Stream subtitles to a browser, replay dialogue and attach media to Anki cards. |
