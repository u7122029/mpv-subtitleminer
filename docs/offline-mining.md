# Offline mining and pending changes

When AnkiConnect is unreachable, you can still prepare a word edit or sentence card. Keep mpv and the local server available while the miner extracts any requested media. Wait for **Pending** to appear before closing the page. An extraction error or a browser storage failure can prevent the item from being saved.

## Resume after reconnecting

1. Open the same Anki profile you were using when you queued the changes. Check **Settings → Connection → Test connection**.
2. Return to the same browser profile, host and port. Leave the page visible. It checks for eligible work every 15 seconds and when the tab becomes visible.
3. Open **Pending**. An item marked **Retry** can run automatically. Choose **Review** to inspect an item that needs a decision.
4. Verify the result in Anki before sending the same line again.

## Decide what to do

| Message or condition | Next step |
| --- | --- |
| Waiting for Anki | Check that Anki is running with AnkiConnect. Wait for the next check or choose **Retry**. |
| No target was available | Select the desired word card on the page, then choose **Review**. Confirm the destination shown in the prompt. |
| Original mining settings changed | Restore the relevant word or sentence settings, including the note type, field mappings and tags. Review the item again. |
| Target changed | Inspect the original note in Anki. The queued edit cannot overwrite changed fields automatically. If needed, make a fresh selection and send against the updated note. |
| The write may already have completed | Check the target or search for the new sentence in Anki first. If it is there, discard the queued copy. Only retry after confirming the change is missing. |

A queued word edit with a known target retains its note ID and a snapshot of its fields. A newer card appearing in Anki does not redirect the edit. If several pending edits target the same note, the first successful edit can make the later snapshots stale.

**Discard** removes the saved draft and media from this browser. It does not undo a change already written to Anki.

## Where the queue lives

IndexedDB stores pending text, settings, target details and generated media. The queue survives ordinary reloads. The address matters because `127.0.0.1:61777`, `127.0.0.1:61778` and `localhost:61777` use separate storage. Clearing site data can remove pending work. The [Undo history](card-management.md#undo-a-word-edit) is separate and lasts only until reload.

[All guides](../README.md#documentation) · [Troubleshooting](troubleshooting.md) · [FAQ](faq.md)
