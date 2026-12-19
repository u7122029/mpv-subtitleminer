# Audio and screenshots

Select a primary line or range, open **Settings → Media**, change a setting and choose **Preview audio with these settings**. Save once the clip sounds right. To skip media entirely, leave the audio or image field unmapped in the relevant mining settings.

![Audio offsets, image capture and preview controls](../img/media.png)

## Set the clip boundaries

The clip starts at the earliest selected start time and ends at the latest selected end time. Positive offsets extend it and negative offsets trim it. Offsets are in seconds.

For a line from 12.00 to 14.00 seconds, a start offset of 0.25 and an end offset of 0.50 produce a clip from 11.75 to 14.50. The start stops at zero. Including padding, the clip must last between 1 ms and 10 minutes.

| If you hear… | Try this |
| --- | --- |
| A clipped first syllable | Increase the start offset |
| The next speaker | Reduce the end offset or use a small negative value |
| A click at the end | Try a 10 ms fade-out |
| Large differences between scenes | Enable normalisation to −16 LUFS and preview a quiet line and a loud one |

Fades use milliseconds. The default is 5 ms in and 0 ms out. Each is capped at half the padded duration. MP3 and Opus are available in the standard controls.

## Choose an image

| Goal | Setting |
| --- | --- |
| Capture a still automatically | JPEG → **Subtitle midpoint (ffmpeg)** |
| Choose a precise frame | Pause within the selected line or range and choose **Current mpv frame** |
| Include visible subtitles | Choose **Current mpv frame with subtitles** |
| Show movement | Choose animated WebP or AVIF |
| Use another still format | Choose still WebP or AVIF |

mpv uses its own JPEG resolution and quality. If the playhead is outside the selection or capture fails, the miner tries the ffmpeg midpoint without subtitles. A stream that works in mpv may still be inaccessible to ffmpeg. For that case, try current-frame JPEG and leave the audio field unmapped.

## Advanced ffmpeg settings

For a simple filter, enter `volume=1.2` in **Custom audio filters**. In advanced mode, provide the extension and the output arguments together. For example, use `mp3` with the following arguments.

```text
-c:a libmp3lame -b:a 128k -af "volume=1.2, aresample=48000"
```

Advanced audio commands supply their own filters, including any fades or normalisation. Use trusted arguments. Single or double quotes group values containing spaces. Backslashes in paths are preserved. The server passes the arguments directly to ffmpeg without shell expansion.

[All guides](../README.md#documentation) · [Troubleshooting](troubleshooting.md) · [FAQ](faq.md)
