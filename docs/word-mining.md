# Add dialogue to a word card

Use **Add to word card** when the word already exists in Anki. For example, you can save 夕焼け with its reading and definition in Yomitan, then attach the line 夕焼けがきれいだったね。 from the timeline.

## Configure the fields once

1. Open **Settings → Word mining**. Choose the note type used by your vocabulary cards. The deck filter is optional. Leave it empty to search all decks.
2. Check the suggested field mappings against the live preview. For *Subminer Word*, use the [field table](../anki/README.md#subminer-word-word-mining). Keep the dictionary pronunciation in `WordAudio` separate from the dialogue clip in `SentenceAudio`.
3. If using Yomitan, choose the same note type in its Anki settings. Use the markers in the table for the expression, reading and definition. For the sentence, `{cloze-prefix}<b>{cloze-body}</b>{cloze-suffix}` marks the word to highlight.
4. Leave the fields assigned to the miner empty in Yomitan. Save the page settings.

## Select the right card

Look up a word and press **+** in Yomitan, or skip this step for an existing card. Click the dialogue on the timeline. Check **Target** in the bottom bar before sending.

![The target picker with a recent vocabulary card and an older matching note](../img/picker.png)

The automatic choice looks for recent notes of the selected type and deck, searching today and then up to seven days back. **Max card age (minutes)** defaults to five. A value of zero disables the age check. To use an older card, open **Target**, search for the expression, and select it explicitly. The age check applies only to the automatic choice.

Choose **Fill card** for the main example or **Add example** to keep the existing one. Click **Add to word card** and use **Browse** to verify the change. Check the target again on the next send because a successful send normally resets the picker.

![Example word card with the selected expression highlighted in the sentence](../img/word-card.png)

## Send from mpv

With one page connected to the video, press **Ctrl+m** while the desired primary line is on screen. The shortcut uses the current word target and example mode. It takes the on-screen line and its automatically matched translation even if other lines are selected in the browser. Your manual subtitle selection stays intact.

For overlapping lines or duplicate confirmation, send from the page. To change the key, see [Keyboard shortcuts](keyboard-shortcuts.md). To replace an example or reverse an edit, see [Card management](card-management.md).

[All guides](../README.md#documentation) · [Troubleshooting](troubleshooting.md) · [FAQ](faq.md)
