# mpv-subtitleminer

[![Latest release](https://img.shields.io/github/v/release/u7122029/mpv-subtitleminer)](https://github.com/u7122029/mpv-subtitleminer/releases/latest)
[![CI](https://github.com/u7122029/mpv-subtitleminer/actions/workflows/ci.yml/badge.svg)](https://github.com/u7122029/mpv-subtitleminer/actions/workflows/ci.yml)
[![Downloads](https://img.shields.io/github/downloads/u7122029/mpv-subtitleminer/total)](https://github.com/u7122029/mpv-subtitleminer/releases)
[![License](https://img.shields.io/badge/license-GPLv3-blue)](LICENSE)

**Turn a line you hear in mpv into an Anki flashcard.** Follow subtitles and translations side by side in your browser. Select a line to save the dialogue, audio and a screenshot, or press <kbd>Ctrl+m</kbd> in mpv to add the current line to a word card.

[Install](#quick-install) · [Make your first card](#quick-start-guide) · [Shortcuts](#handy-keys) · [Troubleshooting](#troubleshooting) · [Downloads](https://github.com/u7122029/mpv-subtitleminer/releases/latest)

![The mpv-subtitleminer timeline with a Japanese line selected in blue, its matching English translation outlined in green, and the target word 夕焼け in the bottom bar](img/timeline.png)

## Two ways to mine

| [Word mining](#word-mining) | [Sentence mining](#sentence-mining) |
| --- | --- |
| Look up **夕焼け** with [Yomitan](https://yomitan.wiki/), then add the line where you heard it to your vocabulary card. | Save **じゃあ、少し遠回りしよう。** as a new card directly from the subtitles. No dictionary extension required. |
| ![Word card back showing the reading ゆうやけ, the meaning sunset glow and an example with 夕焼け highlighted](img/word-card.png) | ![Sentence card back showing じゃあ、少し遠回りしよう。 and its translation, Then let’s take the long way.](img/sentence-card.png) |

*These examples use original sample dialogue and mock Anki data. The card backs use the [bundled templates](anki/README.md) with audio and pictures turned off.*

## Quick install

1. Install **mpv** using the platform instructions below. Install **ffmpeg** too on macOS and Linux. The Windows release includes it.
2. To make cards, install **Anki** and add **AnkiConnect** under **Tools → Add-ons → Get Add-ons** using code `2055492159`. Restart Anki and leave it open.
3. Run the installer below, then restart mpv. The installer preserves your `mpv.conf` and existing script options.

**Windows** · Install mpv with `winget install mpv`, then run in PowerShell.

```powershell
irm https://raw.githubusercontent.com/u7122029/mpv-subtitleminer/master/install.ps1 | iex
```

**macOS and Linux** · Use `brew install mpv ffmpeg` on macOS or your distribution’s package manager on Linux. Then run in a terminal.

```sh
curl -fsSL https://raw.githubusercontent.com/u7122029/mpv-subtitleminer/master/install.sh | sh
```

<details>
<summary>Manual install, portable mpv and Flatpak</summary>

Download the [release ZIP](https://github.com/u7122029/mpv-subtitleminer/releases/latest) for your system. Copy the contents of its `mpv` directory into your mpv configuration folder, keeping any script options you’ve customised.

| Platform | ZIP target | Configuration folder |
| --- | --- | --- |
| Windows | `x86_64-pc-windows-msvc` | `%APPDATA%\mpv\` or `portable_config\` beside `mpv.exe` |
| Linux | `x86_64-unknown-linux-gnu` | `~/.config/mpv/` or `~/.var/app/io.mpv.Mpv/config/mpv/` for Flatpak |
| macOS | `aarch64-apple-darwin` (Apple Silicon) or `x86_64-apple-darwin` (Intel) | `~/.config/mpv/` |

Some releases may lack a macOS build. The installer can use the Intel build under Rosetta 2 on Apple Silicon. If the Intel build is missing, use an earlier release with `./install.sh --version <tag>` or [build from source](#building-from-source).

</details>

**Updating** · Choose **Update** in the top bar or **Settings → Connection**. You can also rerun the installer. Use the installer once if you’re upgrading from v0.3.0 or earlier.

The mpv script starts a local server and sets up its own IPC socket unless you already have one. The browser talks to AnkiConnect on the same computer. The default setup requires no edits to `mpv.conf` or AnkiConnect.

## Quick start guide

1. Open a video with subtitles in mpv. Press <kbd>Ctrl+o</kbd> when the server starts. The browser should show **Connected**, the video name and the loaded tracks.
2. Open **Settings → Connection** and check mpv, AnkiConnect and ffmpeg. For the bundled cards, choose **Install** next to **Subminer note types**. Skip this if you use your own note types.
3. Pick one of the workflows below. For a first card without a dictionary extension, start with **Sentence mining**.

<details>
<summary>See the setup checklist and customise the cards</summary>

![Connection settings with the mpv, AnkiConnect, ffmpeg and version checks passing and the optional note type installer](img/setup.png)

Choose the accent colour, base font size (12–36 px) and whether word fronts show examples. **Save** remembers your choices. **Install / update styles** applies them to the bundled note types in Anki. Review the affected templates, fields and [audio conversions](anki/README.md) before confirming.

</details>

### Sentence mining

1. In **Settings → Sentence mining**, choose a deck. Click **Use it** beside *Subminer Sentence* or select your own note type. Check the field mapping and **Save**.
2. Select one or more primary lines. A dashed outline shows matching translations. Click translation lines to choose them yourself.
3. Click **Create sentence card**, then **Browse** on the confirmation to see the result in Anki.

### Word mining

1. In **Settings → Word mining**, choose *Subminer Word* or your own note type. Check the field mapping and **Save**. In Yomitan, select the same note type and configure the [field markers](anki/README.md#subminer-word-word-mining).
2. Look up a word on the timeline and press **+** in Yomitan to create a card. You can also use a card you already have.
3. Select the subtitle lines, check **Target** in the bottom bar and click **Add to word card**. To keep an existing example, choose **Add example**.

<details>
<summary>Choose another target, edit examples or undo a change</summary>

![The target picker showing the newest card for 夕焼け and a searchable list of earlier cards](img/picker.png)

Click **Target** to search for another card or open it in Anki. Use **Examples** to overwrite or delete an example. If several examples share the same fields, keep a blank line for each missing translation, sound or picture so the examples stay aligned.

Choose **Undo** on the confirmation or open **Recent changes** for the last ten word-card edits in this tab. Undo checks for later edits before restoring fields. Tags, uploaded files and new sentence cards stay in Anki. Reloading clears the undo history.

</details>

## Handy keys

| Where | Control | Action |
| --- | --- | --- |
| mpv | <kbd>Ctrl+o</kbd> | Open the timeline for this video |
| mpv | <kbd>Ctrl+m</kbd> | Send the current line and matching translation to the target word card |
| mpv | <kbd>Ctrl+e</kbd> | Show or hide the secondary subtitles in mpv |
| mpv | <kbd>Ctrl+a</kbd> | Stop or start the server |
| Browser | <kbd>Space</kbd> | Play or pause when outside Settings and text fields |
| Browser | Drag the ruler or time label | Seek through the video |
| Browser | <kbd>Esc</kbd> | Clear the selection or cancel Settings |

For **Ctrl+m**, keep one page connected to that video. The shortcut uses the current target and example mode, leaving your browser selection intact. Without a selection, it looks up the picked card or the newest eligible card. If several primary lines overlap, select the intended lines on the page instead.

## While you watch

- **Already mined** · A ✓ marks a matching sentence in your configured Anki decks. The page checks cleaned text, including extra examples. Confirm duplicates on the page. Reload to pick up external edits.
- **Offline mining** · If AnkiConnect is unreachable, **Pending** keeps changes and media in this browser. Return to the same address and port. A visible page retries eligible sends every 15 seconds. Choose **Review** for unknown targets or conflicts. If a reply was lost, check Anki before retrying. Clearing site data deletes the queue.
- **Subtitles** · Filter signs and dialogue by ASS style or name. **Settings → Display & text** lets you clean text with regular expressions. To change the default Japanese and English tracks or rebind `mine_key`, edit [the script options](mpv/script-opts/mpv-subtitleminer.conf) in your mpv config folder and restart mpv. Leave `mine_key` empty to disable the shortcut.
- **Multiple videos** · Click **Connect** to discover other mpv windows. Switch timelines with the port selector. Each keeps its own selection until the file changes or the server restarts.

<details>
<summary>Preview audio, adjust fades and capture the current frame</summary>

![Media settings showing audio padding, JPEG capture, loudness normalisation, fades and the preview button](img/media.png)

Select a line or range before opening **Settings → Media** to preview unsaved changes. Positive offsets extend the clip and negative offsets trim it. Audio includes everything between the first and last selected lines, even if you skip a line of text. Clips must last 1 ms to 10 minutes including padding.

Enable loudness normalisation or adjust the fades. The defaults are a 5 ms fade-in and no fade-out. Each fade is capped at half the padded clip. Advanced commands supply their own filters. Use trusted ffmpeg arguments and quote values containing spaces, for example `-af "volume=2, aresample=48000"`. The server passes arguments directly to ffmpeg without shell expansion.

For a specific still, choose **JPEG capture → Current mpv frame** and pause inside the selection. You can include subtitles. If capture fails or playback is outside the selection, ffmpeg takes the midpoint without subtitles. Animated images and audio always use ffmpeg.

The page receives binary media over a local WebSocket and converts it to base64 for AnkiConnect. The cache holds up to 36 MB of encoded media, or one larger file on its own.

</details>

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Ctrl+o does nothing | Check for the server’s startup message. Press Ctrl+a to start it if stopped. Launch mpv from a terminal to see errors. |
| The browser won’t connect | Open the page from mpv. It serves the page on `127.0.0.1`, starting at port `61777`. LAN access and opening `index.html` directly are unsupported. |
| No subtitles or translation | Check the tracks below the toolbar. Play a few lines and check the timeline filters. A hidden secondary track can still supply translations. |
| Anki or media fails | Open **Settings → Connection** for the failing check. Verify Anki is running with AnkiConnect and that ffmpeg is available. |

## Building from source

<details>
<summary>Build the Rust server and Vue page, then install locally</summary>

Use [stable Rust](https://rustup.rs/) with edition 2024 support and [Node.js](https://nodejs.org/) 22.12 or newer. CI uses Node 26. From the repository root, run the following commands.

```sh
cargo build --release --locked
npm --prefix page ci
npm --prefix page run build
```

Run `./install.sh --local` on Linux or macOS, or `.\install.ps1 -Local` in Windows PowerShell. Restart mpv. For hot reload during page development, run `npm --prefix page run dev`.

</details>

---

This is an actively maintained fork of [friedrich-de/mpv-subtitleminer](https://github.com/friedrich-de/mpv-subtitleminer). Use [this fork’s releases](https://github.com/u7122029/mpv-subtitleminer/releases) for the features shown here. [GNU GPL v3](LICENSE).
