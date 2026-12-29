# Installation and updates

Use the [quick installer](../README.md#quick-install) for a standard installation. For a portable copy of mpv, a specific release or a manual installation, first identify the folder used by the mpv window you actually launch.

## What you need

| Component | When you need it |
| --- | --- |
| mpv and a text subtitle track | Watching and selecting dialogue |
| A browser on the same computer | Viewing the timeline and sending cards |
| Anki with AnkiConnect | Creating or editing cards and installing note types |
| ffmpeg | Extracting audio, animated images and midpoint screenshots. The Windows release includes it. |
| [Yomitan](https://yomitan.wiki/) | Looking up words and creating vocabulary cards from the browser. Optional for existing cards and sentence mining. |

In Anki, open **Tools → Add-ons → Get Add-ons**, enter `2055492159` and restart Anki. Leave it running for the [first card walkthrough](quick-start.md).

## Find the configuration folder

| Installation | Typical folder |
| --- | --- |
| Windows | `%APPDATA%\mpv\` |
| Portable Windows | `portable_config\` alongside `mpv.exe` |
| macOS or Linux | `~/.config/mpv/` or `$XDG_CONFIG_HOME/mpv/` |
| Linux Flatpak | `~/.var/app/io.mpv.Mpv/config/mpv/` |

The Windows installer looks for an existing portable folder beside the mpv executable it finds. On Linux, if both native and Flatpak mpv are installed, specify the Flatpak folder explicitly when installing for that copy.

## Choose a folder or version

Run these examples from a checkout of the repository or a directory containing the downloaded installer. Omit the version option to install the latest release. Replace the example path with your actual folder.

**PowerShell**

```powershell
.\install.ps1 -ConfigDir 'D:\Players\mpv\portable_config' -Version v0.9.0
```

**Linux or macOS**

```sh
./install.sh --config-dir "$HOME/.config/mpv" --version v0.9.0
```

The installers preserve existing script options and leave `mpv.conf` alone. Restart mpv after installing.

## Manual installation

Choose the matching asset from the [latest release](https://github.com/u7122029/mpv-subtitleminer/releases/latest).

| Platform | Download |
| --- | --- |
| Windows x86-64 | `mpv-subtitleminer-x86_64-pc-windows-msvc.zip` |
| Linux x86-64 | `mpv-subtitleminer-x86_64-unknown-linux-gnu.zip` |
| macOS on Apple Silicon | `mpv-subtitleminer-aarch64-apple-darwin.zip` |
| macOS on Intel | `mpv-subtitleminer-x86_64-apple-darwin.zip` |

Some releases lack a macOS build. The installer can use the Intel build under Rosetta 2 on Apple Silicon. If the Intel package is unavailable, choose an earlier release or [build locally](development.md).

Extract the ZIP and copy the contents of its `mpv` folder into your configuration folder. Keep a copy of any customised script options. The resulting paths on Linux and macOS should look like this.

```text
mpv/
├── index.html
├── mpv-subtitleminer
├── scripts/
│   └── mpv-subtitleminer.lua
└── script-opts/
    └── mpv-subtitleminer.conf
```

On Windows the server is `mpv-subtitleminer.exe` and the ZIP includes `ffmpeg.exe` beside it. On Linux and macOS, check that the server is executable and that mpv can find ffmpeg. If you see `mpv/mpv/scripts`, move the inner folder's contents up one level.

## Check and update

Open a video, press **Ctrl+o**, then open **Settings → Connection**. The checklist reports the page and server versions separately. If they differ, reopen the page from mpv after restarting the player.

Choose **Update** when offered, or rerun the installer. Then close mpv and open it again, because it only loads the new script at startup. The page shows **Restart mpv to finish updating** until you do. The app and the [Anki card styles](../anki/README.md#card-style-version) have separate versions. Updating the app leaves your existing Anki templates in place.

[All guides](../README.md#documentation) · [Troubleshooting](troubleshooting.md) · [FAQ](faq.md)
