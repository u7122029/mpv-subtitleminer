# Configure subtitles and languages

The primary track supplies the study sentence and media timing. The optional secondary track supplies the translation. Both need text subtitles. A video with words burned into the picture has no subtitle text for the miner to read.

## Change the language pair

Edit `script-opts/mpv-subtitleminer.conf` in the [configuration folder](installation.md#find-the-configuration-folder) used by mpv. Restart mpv after saving. The [shipped options](../mpv/script-opts/mpv-subtitleminer.conf) use Japanese and English. For Spanish dialogue and English translations, try these values.

```ini
auto_secondary_sub=yes
primary_sub_langs=es,spa,spanish,español
secondary_sub_langs=en,eng,english
show_secondary_sub=no
```

The script checks track language codes and titles, favouring dialogue over forced, signs and songs tracks. If you add a subtitle file later, it checks again and may change the secondary track it chose. It keeps one you chose yourself. Set `auto_secondary_sub=no` to choose both tracks yourself.

Load an external text subtitle file in mpv if the video lacks a suitable track. The script checks again when tracks are added. Verify the loaded names below the page toolbar, especially when several tracks have similar labels.

## Switch tracks

Use the **Subtitles** and **Secondary** menus at the top of the page. They list every subtitle track in the video, including files you added. A forced or signs track is empty during dialogue, and a track made of pictures has no text to mine.

You can also switch in mpv:

- **j** and **J** step the main subtitle through every track. When they reach the track in use as the secondary, it moves to the main slot and goes back once you step on.
- **g** then **s** lists tracks for the main subtitle, and **g** then **S** for the secondary. The lists need mpv 0.39 or newer.
- The subtitle button in mpv’s on-screen controls works the same way.

mpv can’t show one track in both places, so choosing the other one’s track swaps them. Each column shows lines from its current track only. Lines from another track come back when you switch back to it. The script takes over mpv’s own **j**, **J**, **g s** and **g S** keys. If your `input.conf` sets any of them, your setting is used.

## Choose a translation

**Ctrl+e** toggles the secondary track’s visibility in the video. A hidden track can still feed the page. The page’s secondary column has its own display control.

Select primary lines to match translations automatically. A secondary line qualifies when its midpoint falls within the primary selection’s span, with 0.3 seconds of slack at each end. Click secondary lines to make a manual selection. Clear those secondary selections to return to automatic matching.

## Filter and clean the text

- Use the column’s **Style** and **Name** filters to hide unwanted ASS dialogue types, such as signs. If the track has one shared style, hiding it may hide every line.
- Under **Settings → Display & text**, enable the cleaning pattern for the relevant column. For example, `\([^)]*\)` removes parenthesised text. Enter the pattern without surrounding slashes. Check the timeline before exporting because cleaning also affects the saved text.
- The filename pattern is separate. It affects how the media title is shown and the source text saved to sentence cards.

## Timeline history

The server retains up to 5,000 recent lines for the current video. The browser shows up to 200. Reloading can recover recent lines while that server is running. Changing files or restarting the server resets the history. **Clear** prevents earlier rows from returning on replay. To deselect without clearing the timeline, press **Esc**.

[All guides](../README.md#documentation) · [Troubleshooting](troubleshooting.md) · [FAQ](faq.md)
