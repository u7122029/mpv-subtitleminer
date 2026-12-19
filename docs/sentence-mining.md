# Create a sentence card

**Create sentence card** creates a new Anki note from the selected dialogue. It works independently of the word-card target, so you can ignore the word setup hint when using this workflow.

## Choose what to save

Open **Settings → Sentence mining**. Select a deck and note type, then check the field mapping. The [bundled sentence note type](../anki/README.md#subminer-sentence-sentence-mining) uses these fields.

| Field | What the miner writes |
| --- | --- |
| `Sentence` | Cleaned primary lines joined in timeline order |
| `Translation` | Automatically matched or manually selected secondary lines |
| `Audio` | The selected time span with your configured padding |
| `Picture` | A still or animated image using the media settings |
| `Source` | The video title prefixed with `source:` when available |
| `Notes` | Reserved for your own notes |

For a custom type, map the primary sentence to the first field if that field would otherwise be empty. Leave unwanted optional fields unmapped. Save your settings.

## Select a scene

1. Click a primary line. Click another to add it to the selection. Click a selected line again to remove it.
2. Check the dashed translation matches. To override them, click the secondary lines you want. Removing the last manual translation restores automatic matching.
3. If a gap warning appears, decide whether to include the skipped dialogue. For example, selecting lines one and three produces text from those two lines but the audio includes line two. Use the gap button to add the missing text.
4. Preview the audio, then click **Create sentence card**. Use **Browse** to check the saved note.

![Text-only sentence card showing the Japanese dialogue and English translation](../img/sentence-card.png)

The miner’s **Undo** applies to word-card edits. Manage newly created sentence cards in Anki. To add a second example to an existing vocabulary card instead, use [word mining](word-mining.md).

[All guides](../README.md#documentation) · [Troubleshooting](troubleshooting.md) · [FAQ](faq.md)
