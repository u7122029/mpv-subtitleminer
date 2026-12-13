# Anki note types

Two note types built for mpv-subtitleminer's two mining workflows.

Install or update them with Anki running (AnkiConnect required), either from the page (Settings → Connection → Setup checklist → **Install**), or from a clone with:

```sh
node anki/install-note-types.mjs
```

Both use the definitions in `note-types.json` and the logic in `note-types-core.mjs`.

Re-running the script updates the card templates and styling of existing note types; fields and notes are never touched. Edit `style.css` and the `*-front.html` / `*-back.html` files, then re-run it.

## Subminer Word (word mining)

Yomitan creates the card, then **Add to word card** fills in the sentence, translation, audio and screenshot.

| Field               | Filled by          | Yomitan marker                                      | App setting (Settings → Word mining) |
| ------------------- | ------------------ | --------------------------------------------------- | ------------------------------------ |
| Expression          | Yomitan            | `{expression}`                                      | Front field                          |
| Reading             | Yomitan            | `{reading}`                                         |                                      |
| Furigana            | Yomitan            | `{furigana-plain}`                                  |                                      |
| PitchAccent         | Yomitan            | `{pitch-accent-graphs}`                             |                                      |
| WordAudio           | Yomitan            | `{audio}`                                           |                                      |
| Glossary            | Yomitan            | `{glossary}`                                        |                                      |
| Sentence            | Yomitan, then app  | `{cloze-prefix}<b>{cloze-body}</b>{cloze-suffix}`   | Sentence field                       |
| SentenceTranslation | app                | (leave empty)                                       | Secondary sentence field             |
| SentenceAudio       | app                | (leave empty)                                       | Audio field                          |
| Picture             | app                | (leave empty)                                       | Image field                          |
| MoreExamples        | app                | (leave empty)                                       | Extra examples field                 |
| Notes               | you                | (leave empty)                                       |                                      |

Yomitan bolds the looked-up word in `Sentence`; when the app replaces the sentence with the full subtitle line it keeps that bold, and the card highlights it.

A card can collect several examples. The first one mined fills Sentence / SentenceTranslation / SentenceAudio / Picture; mining the same card again appends a block (sentence, translation, audio, screenshot) to `MoreExamples`, shown under "More examples" on the back. The selection bar's **Fill card / Add example** toggle overrides the automatic choice.

## Subminer Sentence (sentence mining)

Created from scratch by **Create sentence card**.

| Field       | App setting (Settings → Sentence mining) |
| ----------- | ---------------------------------------- |
| Sentence    | Primary sentence field                   |
| Translation | Secondary sentence field                 |
| Audio       | Audio field                              |
| Picture     | Image field                              |
| Source      | Metadata field                           |
| Notes       | (yours)                                  |
