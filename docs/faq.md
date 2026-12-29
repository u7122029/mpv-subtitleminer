# Frequently asked questions

## Do I need Yomitan?

No. [Sentence mining](sentence-mining.md) creates a new note directly from the timeline. You can also use **Target** to add context to an existing vocabulary card. Yomitan is useful when you want to create a vocabulary card during a dictionary lookup.

## Can I use my own Anki note type?

Yes. Choose it in **Word mining** or **Sentence mining** and check each field. Map only the fields you want the miner to write. For several examples on one note, see [how to keep media aligned](card-management.md#keep-media-aligned). Installing the bundled types is optional.

## Does it work with languages other than Japanese?

Yes. Japanese and English are the default track preferences. [Change the language lists](subtitle-configuration.md#change-the-language-pair) to suit your material. The translation comes from a second subtitle track. The miner does not translate dialogue itself.

## Can I use external subtitles?

Yes. Load a text subtitle file such as SRT or ASS into mpv and play a line. Check the track names on the page. Image subtitles and words burned into the video have no extractable dialogue text.

## Can I use the timeline without Anki?

Yes. Open the page with **Ctrl+o** to follow subtitles, look up words, replay audio or scrub the video. Card operations require AnkiConnect. After configuring mining, you can [queue sends](offline-mining.md) while Anki is closed.

## Can I use more than one mpv window?

Yes. Each window needs its own IPC socket and server port. The script normally handles both. Press **Ctrl+o** in the desired window or use **Connect** and the port selector. Check the video name before sending. For **Ctrl+m**, leave only one page pointed at that video.

## Can I mine a stream?

It depends on the source. Subtitle text can reach the timeline if mpv exposes a text track. Audio and animated pictures require ffmpeg to open the source separately. For a still, pause inside the selection and try [current-frame JPEG capture](media-settings.md#choose-an-image).

## Can I open the page on my phone?

The server listens on IPv4 loopback. Open the page on the computer running mpv. A LAN address or a copy of `index.html` opened from disk will not connect.

## Where is my data stored?

The page saves settings in local storage, along with your AI service's API key if you use [AI help](episode-mining.md#ai-help), and pending sends with media in IndexedDB. Each browser profile and address has separate storage. The running server keeps recent dialogue in memory. A reload clears the tab’s Undo history. Anki stores completed notes and uploaded media in the active collection.

## What happens when I update?

The installer preserves existing script options. Browser settings remain associated with their original address. The application and [Anki templates](../anki/README.md#card-style-version) update separately. Review the installer prompt before replacing customised templates or shared CSS.

## Can I undo a send?

For word-card fields, use **Undo** or **Recent changes** before reloading. The miner checks for subsequent edits. Manage new sentence notes directly in Anki. If a send is still queued, open **Pending** and check [whether it already succeeded](offline-mining.md#decide-what-to-do) before discarding or retrying it.

[All guides](../README.md#documentation) · [Troubleshooting](troubleshooting.md)
