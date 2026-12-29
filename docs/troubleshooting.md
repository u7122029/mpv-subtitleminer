# Troubleshooting

If the page opens, start with **Settings → Connection**. Check the video name, mpv connection, AnkiConnect, ffmpeg and the page and server versions. The note types are optional. If a send lost its confirmation, check Anki before retrying.

| Symptom | Start here |
| --- | --- |
| Ctrl+o does nothing or the server stops | [Player startup](#player-startup) |
| Disconnected, wrong video or missing settings | [Browser connection](#browser-connection) |
| Empty timeline, missing translations or wrong language | [Subtitle tracks](#subtitle-tracks) |
| Audio fails, clips are cut short or images are missing | [Audio and pictures](#audio-and-pictures) |
| No target, wrong card or disabled send button | [Anki and targets](#anki-and-targets) |
| Ctrl+m fails or sends a different line | [Mining shortcut](#mining-shortcut) |
| Pending changes, lost confirmations or duplicate warnings | [Pending changes](#pending-changes) |
| Misaligned examples, failed Undo or broken styling | [Card editing and appearance](#card-editing-and-appearance) |

## Player startup

**No startup message.** Restart mpv after installation. If `auto_start=no` is set, press **Ctrl+a** once to start the server. This key toggles the server, so pressing it on a running server stops it.

**Still nothing.** Compare the installed files with the [expected layout](installation.md#manual-installation). Check the copy of mpv that opened the video. Portable Windows and Flatpak installations can use different folders from a system installation. The Lua script belongs under `scripts/`. The server and `index.html` sit directly in the configuration folder.

**Socket belongs to another instance.** Check for a fixed `input-ipc-server` shared by several windows. Give each window a unique socket or let the script create one automatically.

**No free port.** The default list runs from 61777 through 61781. Close unused player windows or configure additional available ports in the [script options](../mpv/script-opts/mpv-subtitleminer.conf). Keep the page’s connection settings in sync and restart mpv.

## Browser connection

- **Page will not load.** Press **Ctrl+o** in the desired mpv window. If the browser fails to launch, try `http://127.0.0.1:61777/` with the actual port shown in mpv. Use HTTP on the same computer.
- **Wrong video.** Click **Connect** to rediscover players and choose the right port. Confirm the video name and loaded tracks.
- **Settings or pending items disappeared.** Return to the original browser profile, hostname and port. Switching from `127.0.0.1` to `localhost` also switches browser storage. Avoid clearing site data while work is pending.
- **Page and server versions differ.** Close the old tab, restart mpv and reopen with **Ctrl+o**. If the mismatch persists, [reinstall the same release](installation.md) into the active configuration folder.

## Subtitle tracks

**The track menus are greyed out, or j skips a track after an update.** Close every mpv window and open the video again. mpv keeps running the old script until it restarts.

**No rows appear.** Play across a subtitle boundary. Confirm that mpv has selected a text track, then check the page’s style and name filters. Try a local video with a known text subtitle file. The server receives lines as they play. It cannot read text baked into the video picture.

**Missing translation.** Check the secondary track name and whether the secondary column is visible on the page. **Ctrl+e** controls display in the player. A signs or songs track is empty during dialogue. If one is selected, choose the dialogue track from the **Secondary** menu on the page and check the [language preferences](subtitle-configuration.md).

**Wrong translation on the card.** Click the intended secondary lines manually. Check the secondary field mapping if the translation appears on the timeline but never reaches Anki.

## Audio and pictures

**ffmpeg missing.** Check **Settings → Connection**. On Windows, look for `ffmpeg.exe` beside the server. On Linux or macOS, run `ffmpeg -version` in a terminal. If the terminal finds it but the checklist does not, compare the environment used to launch mpv. Restart the player after fixing the installation.

**Preview fails.** Try one short line in a local file with standard MP3 and JPEG settings. Disable advanced arguments and custom filters for this test. If that works, restore one setting at a time. An audio clip must be at least 1 ms and at most 10 minutes after padding.

**Audio cuts off or includes extra speech.** Check [start and end offsets](media-settings.md#set-the-clip-boundaries). Selected lines form a continuous clip even if you skip a line of text.

**Wrong frame or no picture.** Pause within the selected line before using current-frame capture. Select **Current mpv frame with subtitles** if needed. Outside the selection, the fallback is a midpoint still without subtitles. For network streams, try current-frame capture without audio to isolate ffmpeg access problems.

## Anki and targets

**AnkiConnect unavailable.** Open Anki with the intended profile, check that AnkiConnect is enabled and restart Anki after installation. Use **Test connection** in **Settings → Connection**. The page expects AnkiConnect at `127.0.0.1:8765`.

**Wrong or outdated word target.** Check the configured note type and deck against Yomitan. Open **Target** and select the card explicitly. The default five-minute age limit applies to automatic targets. See [target selection](word-mining.md#select-the-right-card).

**Create sentence card is missing or disabled.** Save a deck, note type and primary sentence field under **Sentence mining**. Select at least one primary line. A translation alone cannot create a sentence card.

## Mining shortcut

Keep one page connected to the video and press **Ctrl+m** while exactly one visible primary line is on screen. Check that the line is present on the timeline and word mining is configured. Use the page if multiple lines overlap, a duplicate needs confirmation or you want to send a selected range. If the key does nothing, inspect [the binding](keyboard-shortcuts.md#rebind-the-mining-shortcut) and restart mpv.

## Pending changes

Open **Pending** and keep the page visible. If an item needs review, read its reason. A lost reply may mean Anki already saved the card. Search for the sentence or inspect the target before retrying. Follow the [queue recovery steps](offline-mining.md#decide-what-to-do) for changed fields, unknown targets and uncertain writes.

A ✓ can refer to a different note. Check the matched text and reload after edits made outside the page. Finish any needed Undo operations before reloading.

## Card editing and appearance

- **Different example counts.** Use **Open in Anki** to [restore blank positions](card-management.md#keep-media-aligned) in fields with missing media or translations.
- **Undo refused.** Inspect the note for later edits. The miner stops when fields it would restore have changed.
- **Style update incomplete.** Use **Repair style** in the setup checklist. Review the [installer’s proposed changes](../anki/README.md#card-style-version) before confirming. Saving appearance preferences alone does not update Anki.

## Still stuck?

Launch mpv from a terminal with a sample video and reproduce the issue. In a [bug report](https://github.com/u7122029/mpv-subtitleminer/issues), include your operating system, installation method, page and server versions, the failing checklist item, steps to reproduce and relevant error text. Remove personal paths, private subtitle text and card contents before posting.

[All guides](../README.md#documentation) · [FAQ](faq.md)
