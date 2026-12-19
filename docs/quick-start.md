# Make your first card

Start with a sentence card. You can do this with just one subtitle track and no dictionary extension. Have [mpv, Anki and AnkiConnect installed](installation.md) and keep Anki open.

## 1. See the dialogue

Open a video with text subtitles in mpv and press **Ctrl+o**. Check that the browser shows **Connected** and the correct video. Play until a line appears, then pause. The timeline fills as mpv displays subtitles.

![Selected dialogue and an automatically matched translation](../img/timeline.png)

In the example, the blue line is selected. The green dashed outline marks its translation. The ✓ on an earlier line means that sentence was found in Anki.

## 2. Set up a destination

1. Open **Settings → Connection**. Check mpv, AnkiConnect and ffmpeg.
2. If the bundled note types are missing, click **Install** beside **Subminer note types**. Read the proposed changes and confirm. If you already use a compatible note type, skip this step.
3. Open **Sentence mining**. Choose a deck and click **Use it** beside *Subminer Sentence* or select your own note type.
4. Check that **Primary sentence field** points to the field shown on the card front. For a text-only first test, leave audio and image unmapped. Click **Save**.

![The setup checklist before installing the optional note types](../img/setup.png)

## 3. Send and verify

Click one primary line, then **Create sentence card**. Choose **Browse** in the confirmation and check the sentence in Anki. If the page shows **Pending**, [check the queue](offline-mining.md) before sending again.

To add sound and a picture, map the audio and image fields in **Sentence mining** and save. Try another line. Use **Settings → Media** to [adjust the clip](media-settings.md).

## Next steps

- [Add context to a word you looked up](word-mining.md)
- [Combine several lines into one sentence card](sentence-mining.md)
- [Load another subtitle language](subtitle-configuration.md)

[All guides](../README.md#documentation) · [Troubleshooting](troubleshooting.md) · [FAQ](faq.md)
