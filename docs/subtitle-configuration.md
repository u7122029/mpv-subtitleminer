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

The script checks track language codes and titles, favouring dialogue over forced, signs and songs tracks. It respects an already selected secondary track. Set `auto_secondary_sub=no` to choose both tracks yourself in mpv.

Load an external text subtitle file in mpv if the video lacks a suitable track. The script checks again when tracks are added. Verify the loaded names below the page toolbar, especially when several tracks have similar labels.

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
