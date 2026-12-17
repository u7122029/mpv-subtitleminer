# Anki note types

Two note types built for mpv-subtitleminer's two mining workflows.

Install or update them with Anki running (AnkiConnect required), either from the page (Settings → Connection → Setup checklist → **Install**), or from a clone with:

```sh
node anki/install-note-types.mjs
```

Both use the definitions in `note-types.json` and the logic in `note-types-core.mjs`.

Re-running the script updates the card templates and styling of existing note types; fields and notes are never touched. Edit `style.css` and the `*-front.html` / `*-back.html` files, then re-run it.

### Card style version

The back of every card shows the installed version of these templates in small print at the bottom ("Card style v1"). When the page comes with a newer version than the one in Anki, the setup checklist and the note-type line under each picker offer **Update card style**. Updating replaces the templates and styling only.

The number is `styleVersion` in `note-types.json`; the installer writes it wherever the files say `%STYLE_VERSION%`. **Bump it whenever you change `style.css` or a template**, so installed cards can be told apart from the new ones.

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

A card can collect several examples. The first one mined fills Sentence / SentenceTranslation / SentenceAudio / Picture; mining the same card again appends a block (sentence, translation, audio, screenshot) to `MoreExamples`. The selection bar's **Fill card / Add example** toggle overrides the automatic choice, and its **Examples** menu lists the card's examples and can overwrite or delete any one of them.

The front shows the word, with each example's sentence in a collapsed pane (looked-up word highlighted). The back shows every example in the same box: sentence, translation, audio and screenshot.

Audio in `MoreExamples` is stored as an `<audio>` player rather than `[sound:…]`, because Anki autoplays every `[sound:…]` on a side, including ones inside a collapsed pane on the front. Examples added before this change still use `[sound:…]` and play on the front until they're overwritten.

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
