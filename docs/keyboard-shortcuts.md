# Keyboard shortcuts

The active window determines which shortcuts work. Press **Ctrl+o** while mpv has focus to open the correct timeline.

| Window | Control | Effect |
| --- | --- | --- |
| mpv | <kbd>Ctrl+o</kbd> | Open the page for this player |
| mpv | <kbd>Ctrl+m</kbd> | Send the current primary line and its matching translation to a word card |
| mpv | <kbd>Ctrl+e</kbd> | Toggle the secondary subtitles on the video |
| mpv | <kbd>j</kbd> / <kbd>J</kbd> | Step the main subtitle forwards or backwards through every track |
| mpv | <kbd>g</kbd> then <kbd>s</kbd> / <kbd>S</kbd> | Choose the main / secondary subtitle from a list |
| mpv | <kbd>Ctrl+a</kbd> | Stop a running server or start a stopped one |
| Timeline | <kbd>Space</kbd> | Play or pause outside Settings and text fields |
| Timeline | <kbd>Esc</kbd> | Deselect the subtitle lines |
| Timeline | Drag the ruler or time label | Seek in the video |
| Settings | <kbd>Esc</kbd> | Cancel unsaved changes |
| Target picker | <kbd>↑</kbd> / <kbd>↓</kbd> | Move between results |
| Target picker | <kbd>Enter</kbd> | Choose the highlighted result |
| Target picker | <kbd>Esc</kbd> | Close the picker |

## Rebind the mining shortcut

In your [mpv configuration folder](installation.md#find-the-configuration-folder), edit `script-opts/mpv-subtitleminer.conf`. Change the existing `mine_key` line, or add it if you installed an earlier version.

```ini
mine_key=Ctrl+Shift+m
```

Use `mine_key=` to disable this binding. Restart mpv to apply the change.

## Mine without switching windows

Open the page once, configure [word mining](word-mining.md) and keep just one page pointed at this video. Press the mining key while the line is visible. Watch mpv for confirmation. A multi-line selection in the browser stays selected, and the shortcut takes the current on-screen line. Use the page for multi-line ranges, overlapping dialogue, duplicate confirmation and new sentence cards.

[All guides](../README.md#documentation) · [Troubleshooting](troubleshooting.md) · [FAQ](faq.md)
