> **Fork notice:** this is an actively developed fork of [friedrich-de/mpv-subtitleminer](https://github.com/friedrich-de/mpv-subtitleminer), which was archived on November 20, 2026. See [New in this fork](#new-in-this-fork) for what's been added since.

# mpv-subtitleminer

Learn a language from the shows you watch in mpv. As a video plays, its subtitles stream to a page in your browser, where you can:

- **Look up words** with Yomitan or any other pop-up dictionary.
- **Mine Anki cards** with the sentence, its translation, an audio clip and a screenshot. Add them to a card you just made in Yomitan, or create a new sentence card from scratch.
- **Follow along on a timeline** that shows the primary and secondary subtitles side by side, replays any line's audio, and lets you scrub through the video.

How it works: an mpv script starts a small local server alongside mpv. The server reads the subtitles over mpv's IPC interface, cuts the audio and screenshots with ffmpeg, and hosts the page at `http://127.0.0.1:61777/`. The page talks to Anki through the AnkiConnect add-on. Everything runs on your computer.

New here? Start with [Quick install](#quick-install), then follow the [Quick start guide](#quick-start-guide) to make your first card.

> **Note:** this is an early release, so expect some rough edges.

## Setup

### Quick install

1. Install **mpv** (Windows: `winget install mpv`; macOS: `brew install mpv`; Linux: your package manager). On Linux and macOS also install **ffmpeg** (Windows releases include it).
2. In Anki, install the **AnkiConnect** add-on (code `2055492159`) and keep Anki running while you mine.
3. Run the installer:
   - **Windows** (PowerShell):
     ```powershell
     irm https://raw.githubusercontent.com/u7122029/mpv-subtitleminer/master/install.ps1 | iex
     ```
   - **Linux / macOS**:
     ```sh
     curl -fsSL https://raw.githubusercontent.com/u7122029/mpv-subtitleminer/master/install.sh | sh
     ```
4. Open a video with subtitles in mpv and press <kbd>Ctrl+o</kbd> to open the page.
5. Open ⚙ Settings → **Connection**. The setup checklist shows what's working and how to fix what isn't, and can install the ready-made [note types](anki/README.md).

The installer finds mpv's config folder (including portable and Flatpak installs), and copies the server, the page and the mpv script into it. Your `mpv.conf` and `script-opts/mpv-subtitleminer.conf` are left alone.

**Updating:** when a new version is out, the page shows an **Update to vX** button (top bar and Settings → Connection). It installs the new release and restarts the server, and the page reloads itself. Running the installer again also updates. Servers before v0.4.0 can't update themselves, so update from v0.3.0 or older with the installer once.

There's no `mpv.conf` editing and no AnkiConnect configuration:

- **mpv:** the script sets up mpv's IPC socket itself. An `input-ipc-server` line you already have is still used.
- **AnkiConnect:** the page is served by the server at `http://127.0.0.1:<port>/`, an address AnkiConnect accepts with its default settings.

### Manual install

1. Download the `.zip` for your platform from the [Releases page](https://github.com/u7122029/mpv-subtitleminer/releases) and extract it.
2. Copy the files from its `mpv` folder into your mpv config folder:
   - **Windows**: `%APPDATA%\mpv\` (e.g. `C:\Users\YourName\AppData\Roaming\mpv\`). Create the folder if it doesn't exist.
   - **Linux/macOS**: `~/.config/mpv/`
   - **Flatpak**: `~/.var/app/io.mpv.Mpv/config/mpv/`

### Quick start guide

Your first card, from a fresh install. Keep Anki open throughout.

#### 1. Open the page

1. Open a video with subtitles in mpv. The on-screen message `[mpv-subtitleminer vX.Y.Z] server started` means the server is running.
2. Press <kbd>Ctrl+o</kbd> in mpv. The page opens in your browser.
3. Check the top bar: it should say **Connected**, and the row below it names the video and subtitle tracks mpv has loaded. Subtitles appear in the timeline as they play.

#### 2. Check the setup

Open ⚙ **Settings → Connection**. Every line of the **Setup checklist** should be green: mpv, AnkiConnect, ffmpeg and versions. Anything that isn't comes with a hint on how to fix it.

On the **Subminer note types** line, press **Install** to add the ready-made note types to Anki. This is optional, but it's the quickest way to start (any note type works).

Before confirming an update, review the templates, shared styling, missing fields and existing notes affected by [audio conversion](anki/README.md).

#### 3. Choose how you mine

|                  | Word mining                                                                              | Sentence mining                                     |
| ---------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------- |
| **What it does** | Fills in a card you just made with Yomitan: sentence, translation, audio and screenshot. | Makes a new card from the selected subtitles alone. |
| **You need**     | The [Yomitan](https://yomitan.wiki/) browser extension, set up to add cards to Anki.     | Nothing else.                                       |
| **Set it up in** | Settings → **Word mining**                                                               | Settings → **Sentence mining**                      |

#### 4. Set it up

**Word mining**

1. In Settings → **Word mining**, press **Install in Anki** and then **Use it** next to _Subminer Word_, or pick your own note type.
2. Check the field mapping: the fields are matched by name, and the card preview shows what the miner will fill in.
3. In Yomitan's Anki settings, use the same note type with the field markers from [the note type docs](anki/README.md#subminer-word-word-mining).
4. Press **Save**.

**Sentence mining**

1. In Settings → **Sentence mining**, choose a deck. Then press **Install in Anki** and **Use it** next to _Subminer Sentence_, or pick your own note type.
2. Check the field mapping, then press **Save**.

#### 5. Mine a card

**Word mining**

1. Look up a word in a subtitle line with Yomitan and press its add button (**+**) to create the card.
2. Click the subtitle line(s) you want on the card. The matching translation lines are included automatically.
3. In the bar at the bottom, check the target (your newest card, or pick another from the list), then press **Add to word card**.

**Sentence mining**

1. Click the subtitle line(s) you want on the card.
2. Press **Create sentence card** in the bar at the bottom.

A message confirms the card was saved. Its **Browse** button opens the card in Anki.

#### Mining from mpv and undoing edits

With the page connected, press **Ctrl+m** while a primary subtitle is on screen. The page sends that line and its automatically matched translation to the word card using the current target and example mode. Without a selection it looks up the picked card or the newest eligible card. Any lines selected in the browser stay selected. mpv shows the result. If confirmation is lost, check Anki before trying again.

Keep just one page focused on that video. When multiple visible primary lines overlap, select the intended lines and send from the page. Change `mine_key` in `script-opts/mpv-subtitleminer.conf` to rebind the shortcut, or leave it empty to disable it. Restart mpv after changing the setting.

Choose **Undo** on a confirmation or open **Recent changes** for the last ten word-card edits in this tab. Undo restores fields changed by filling, appending, overwriting or deleting an example. It stops if those fields have changed in Anki. Tags, uploaded files and newly created sentence cards are left alone. Reloading clears the history.

#### Handy keys

| Where | Key                 | Does                                |
| ----- | ------------------- | ----------------------------------- |
| mpv   | <kbd>Ctrl+o</kbd>   | Open the page                       |
| mpv   | <kbd>Ctrl+m</kbd>   | Send current line to the word card  |
| mpv   | <kbd>Ctrl+a</kbd>   | Stop or start the server            |
| mpv   | <kbd>Ctrl+e</kbd>   | Show or hide the secondary subtitle |
| Page  | <kbd>Space</kbd>    | Play or pause                       |
| Page  | Drag the time ruler | Scrub through the video             |
| Page  | <kbd>Esc</kbd>      | Close Settings without saving       |

#### Already-mined lines

A ✓ marks primary lines that match an example in the configured word or sentence deck. The page checks cleaned text against the mapped sentence fields and extra examples. It remembers matches for the current video and updates them after writes and Undo. Reload to pick up external edits. The page asks before adding a duplicate. If Ctrl+m detects one, send from the page to confirm.

#### Offline mining

If AnkiConnect is unreachable, send as usual. **Pending** lists saved changes and media in this browser's IndexedDB. Return to the same address and port to see them. Clearing site data removes the queue.

The visible page checks for work every 15 seconds. A queued word edit keeps its original note ID and checks the saved fields again. If no target was available, choose **Review** and confirm the destination. Changed notes or settings need review too. If a reply was lost, check Anki before retrying or discarding the item. A write may already have succeeded.

#### Card appearance

In **Settings → Connection**, choose an accent colour, a base font size (12–36 px) and whether word fronts show example panes. Choose **Install / update styles** and review the installer prompt. Changes apply to both bundled note types. Saving settings alone keeps the choices for the next install.

### Local connections and media settings

Open the page with <kbd>Ctrl+o</kbd> in mpv. The server listens on IPv4 loopback only. Browser connections require a page served over HTTP from `127.0.0.1` or `localhost`. LAN access and opening `index.html` directly from disk are unsupported. Browser settings are separate for each address and port.

Click **Connect** again to discover more mpv instances on the configured ports. Use the port selector to switch timelines. Each instance keeps its own selection until the file changes or the server restarts.

In **Settings → Media**, enable loudness normalisation or set fade lengths in milliseconds. Select a primary line or range before opening settings to preview the unsaved audio options. The defaults keep the original 5 ms fade-in and no fade-out. Each fade is limited to half the padded clip length. Advanced audio commands supply their own filters.

Under **Settings → Media → JPEG capture**, choose **Current mpv frame** to capture the picture you see, optionally with subtitles. Pause inside the selected line or range to pick an exact frame. This also works when mpv can play a stream that ffmpeg cannot open directly. mpv uses its own JPEG quality and resolution, so the saved picture may be larger.

The default is the subtitle midpoint. If the playhead is outside the selection or mpv capture fails, ffmpeg takes the midpoint without subtitles using your configured image settings. Audio, animated images, other formats and advanced commands always use ffmpeg.

The page receives media as binary files over the local WebSocket and caches up to 36 MB of encoded media. A larger file can occupy the cache alone. The page converts the files to base64 when uploading to AnkiConnect. Older pages and servers can still use the JSON media format.

Audio clips must last between 1 millisecond and 10 minutes including padding. Advanced ffmpeg arguments are trusted input. Use single or double quotes to group values with spaces, for example `-af "volume=2, aresample=48000"`. Backslashes in paths are preserved. Outside single quotes, `\"` inserts a literal double quote. The server passes arguments directly to ffmpeg without shell expansion.

### Building from source

Requirements: [Rust](https://rustup.rs/) (stable, 2024 edition) and [Node.js](https://nodejs.org/) 22.12 or newer (CI uses 26).

```sh
# Server
cargo build --release

# Web page (outputs a single self-contained page/dist/index.html)
cd page
npm ci
npm run build
```

Then install the build into mpv's config folder:

```sh
./install.sh --local      # Linux / macOS
.\install.ps1 -Local      # Windows (PowerShell)
```

The installer copies these files:

| From                                     | To                                       |
| ---------------------------------------- | ---------------------------------------- |
| `target/release/mpv-subtitleminer(.exe)` | `mpv/mpv-subtitleminer(.exe)`            |
| `page/dist/index.html`                   | `mpv/index.html`                         |
| `mpv/mpv-subtitleminer.lua`              | `mpv/scripts/mpv-subtitleminer.lua`      |
| `mpv/script-opts/mpv-subtitleminer.conf` | `mpv/script-opts/mpv-subtitleminer.conf` |

The script-opts file is only copied if you don't have one yet. A server that's still running is renamed out of the way and replaced, so you don't need to close mpv first. Restart mpv afterwards.

For page development, `npm run dev` in `page/` serves the page with hot reload.

### Releases

Release zips are on the [Releases page](https://github.com/u7122029/mpv-subtitleminer/releases):

- **Linux (x86_64)**: `mpv-subtitleminer-x86_64-unknown-linux-gnu.zip`
- **macOS (Intel)**: `mpv-subtitleminer-x86_64-apple-darwin.zip`
- **macOS (Apple Silicon)**: `mpv-subtitleminer-aarch64-apple-darwin.zip`
- **Windows (x86_64)**: `mpv-subtitleminer-x86_64-pc-windows-msvc.zip` (includes `ffmpeg.exe`)

A release can ship without one or both macOS zips: a macOS build is skipped if GitHub has no macOS build machine free within 15 seconds. Without the Apple Silicon zip, `install.sh` installs the Intel build, which runs under Rosetta 2. Without the Intel zip, install an earlier release with `install.sh --version <tag>` or build from source.

The original project's releases are on [its Releases page](https://github.com/friedrich-de/mpv-subtitleminer/releases), but they don't include anything under [New in this fork](#new-in-this-fork).

## New in this fork

**Timeline and playback**

- A time ruler with labelled and minor ticks, and higher-contrast timeline colours.
- A red playhead that follows mpv's playback position.
- Drag on the ruler (or the playhead's time label) to scrub through the video.
- Play/pause button in the top bar, and <kbd>Space</kbd> to toggle play/pause from the page.
- The timeline scrolls smoothly to each new subtitle.
- The page shows which video and subtitle tracks mpv has loaded (file name, or the track's title and language when it's embedded in the video). Long names are shortened in the middle; hover for the full path.
- The mpv script picks the study-language track as the primary subtitle and loads the translation as a hidden secondary subtitle, so both stream to the page (<kbd>Ctrl+e</kbd> shows/hides it in mpv).

**Anki**

- Live card preview in Settings, rendered with your note type's own templates and styling.
- A Yomitan setup guide in Settings shows the marker to use for each field.
- Fields are mapped automatically by name when you pick a note type.
- Pick which card to add to with a searchable card picker, not just the newest card.
- Each card in the picker has a button that opens it in Anki's browser, with its fields shown in the editor, and brings Anki to the front.
- Add the selection as another example on a card that already has a sentence, or view the card's examples and overwrite or delete any of them.
- If your note type stores several examples in the same fields, keep each translation, sound and picture on the corresponding sentence line. Leave a blank line for any missing value. When the counts disagree, **Open in Anki** lets you correct the note before editing it here.
- Secondary lines that line up with your selected primary lines are included automatically.
- Ready-made note types for both workflows, with an installer, in [`anki/`](anki/README.md).
- Settings → Word mining and Sentence mining link to the docs for the matching ready-made note type, and can install it into Anki (through AnkiConnect, nothing to download) or switch to it.

**Easier setup**

- One-line installers for Windows, Linux and macOS that also update.
- No `mpv.conf` editing: the mpv script creates its own IPC socket (one per mpv window).
- No AnkiConnect configuration: the server hosts the page at `http://127.0.0.1:<port>/`; <kbd>Ctrl+o</kbd> in mpv opens it.
- Setup checklist in Settings → Connection (mpv, AnkiConnect, ffmpeg, versions, updates, note types), with a fix for each problem.
- Install the ready-made note types from the page.
- The version is shown next to the name in the page's top bar and in mpv's on-screen messages (`[mpv-subtitleminer v0.5.0]`).
- One-click updates: the page installs a new release and restarts the server.

**Settings**

- Settings fill the whole window, with a left sidebar for Connection, Word mining, Sentence mining, Display & text and Media. <kbd>Esc</kbd> cancels.

## Features

- Stream subtitles to a web front end and look up words interactively (e.g. with Yomitan).
- Anki integration via AnkiConnect: select your note type, make a card and add the sentence, audio and screenshot.
- Two mining workflows: add to the card you just made, or create a new sentence card from scratch (see [Mining workflows](#mining-workflows)).
- Replay sentences with audio anytime.
- Custom regex to clean subtitle text (e.g. strip parentheticals) before display and Anki export.
- Page title reflects the currently playing media file name.
- Secondary subtitle support: stream mpv secondary subtitles and export them to Anki.
- Timeline view: primary and secondary subs are displayed as parallel columns in a vertical timeline, each independently selectable.
- Overlapping / Simultaneous subtitle handling (Ex: signs, SFX, TL notes) displayed side-by-side in the timeline.
- Style/Name filter: hide or show subtitle lines by their ASS Style or Name, per track, as a live display filter.

## Demo

From the original project, so it doesn't show this fork's interface:

https://github.com/user-attachments/assets/47437d89-54f1-4039-bd17-d1fb8b453725

## Mining workflows

The subtitles you select can be mined to Anki in two ways:

| Word mining                                                                                                                                                                         | Sentence mining                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Adds the sentence, audio and screenshot to a card you just made, e.g. after a Yomitan lookup.                                                                                       | Creates a whole new card with the sentence, audio and screenshot, no existing card needed.                                                       |
| 1. In Settings > Word mining, choose your note type and map its fields.<br>2. Look a word up in Yomitan to make the card.<br>3. Select subtitles.<br>4. Press **Add to word card**. | 1. In Settings > Sentence mining, choose a deck and note type, and map its fields.<br>2. Select subtitles.<br>3. Press **Create sentence card**. |

Ready-made note types for both workflows (with the Yomitan and field settings to use) are in [`anki/`](anki/README.md).

## Usage

- The server starts automatically with mpv, simply open a video with subtitles.
- Press <kbd>Ctrl+o</kbd> in mpv to open the page (served at `http://127.0.0.1:61777/`, or the next port if that one is taken). It connects to mpv automatically.
- Press `Ctrl+a` (in mpv) to toggle/restart the server.
- On the page, drag on the time ruler to scrub, and use the play/pause button or <kbd>Space</kbd> to play or pause. <kbd>Space</kbd> does nothing while you're typing in a text field or have Settings open.
- ⚙ Settings opens a full-window page with sections for Connection, Word mining, Sentence mining, Display & text and Media. <kbd>Esc</kbd> closes it without saving.
- If the video has both Japanese and English subtitles, the Japanese track is shown and the English one is loaded hidden as mpv's secondary subtitle, so both stream to the page. Press `Ctrl+e` to show/hide the English on screen. Languages are configurable in `script-opts/mpv-subtitleminer.conf`.
- Selecting primary lines automatically includes the secondary lines that line up with them (dashed outline); click secondary lines to pick them yourself instead.

## Troubleshooting

1. Open ⚙ Settings → Connection: the setup checklist says what's wrong and how to fix it.
2. Connection errors: restart your browser.
3. Restart the server with `Ctrl+a`.
4. Ensure everything is at the correct place. The final folder structure should look like this:

```
mpv/
├── scripts/
│   └── mpv-subtitleminer.lua
├── script-opts/
│   └── mpv-subtitleminer.conf
├── mpv-subtitleminer.exe
├── ffmpeg.exe (optional; if you don't have ffmpeg in PATH)
└── index.html

```

5. Open mpv from the command line to see error messages. Press Ctrl+a to restart the server and check for errors.
