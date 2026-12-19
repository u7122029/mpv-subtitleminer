# Manage examples and undo edits

Select a subtitle and check the word-card **Target**. Open **Examples** to inspect the sentences already on that card. The buttons act on the chosen note in Anki.

## Which action should I use?

| Goal | Action | When Anki changes |
| --- | --- | --- |
| Complete a new vocabulary card | **Fill card** | When you click **Add to word card** |
| Keep the current examples and add another | **Add example** | When you send |
| Replace a specific example | **Examples → Overwrite** beside the example | When you send the new selection |
| Remove an example | **Delete**, then **Delete?** | On the second click |

A Yomitan card with only the sentence filled in may still default to **Fill card**. A translation, audio, picture or extra example usually makes the miner choose **Add example**. Check the mode if you want to preserve an existing sentence.

## Keep media aligned

The bundled word note stores the first example in the main fields and additional examples in `MoreExamples`. A custom note without an extra examples field can use parallel rows in each field.

For example, if only the second sentence has a translation, keep a blank first row in the translation field.

| Row | Sentence | Translation | Audio |
| --- | --- | --- | --- |
| 1 | 雨、やんだね。 | *blank* | `[sound:rain.mp3]` |
| 2 | 少し歩こうか。 | Want to take a walk? | `[sound:walk.mp3]` |

If the page reports mismatched counts, choose **Open in Anki**, align the populated fields and check the examples again. A completely unused field can remain empty.

## Understand the check mark

A ✓ means the cleaned line matches text in a configured sentence or extra example field. The page searches the configured decks and note types, so a match may belong to a different card. A combined sentence can differ from each individual line.

The page updates the markers after its own edits. Reload after editing directly in Anki. If a duplicate warning appears, check the target before confirming.

## Undo a word edit

Use **Undo** in the success message or **Recent changes** in the toolbar. This tab remembers the last ten word edits until reload. Undo restores changed fields after checking that their values still match what the miner wrote. If a later edit conflicts, inspect the note in Anki. Undo newer changes first when they affect the same fields.

Undo leaves tags and uploaded media files in place. It cannot remove a new sentence card, roll back a style installation or cancel a [pending send](offline-mining.md).

## Change card appearance

In **Settings → Connection**, choose the accent colour, base font size (12–36 px) and whether word fronts show example panes. **Save** remembers the choices. **Install / update styles** applies them in Anki. Review the [template replacement and migration details](../anki/README.md) before confirming, especially if you already customised a template.

[All guides](../README.md#documentation) · [Troubleshooting](troubleshooting.md) · [FAQ](faq.md)
