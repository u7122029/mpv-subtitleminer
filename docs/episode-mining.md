# Mine a whole episode

**Mine episode** finds the words and expressions in a video's subtitles that you don't have in Anki, then makes a card for each one you keep. It reads the whole subtitle track from the file, so you don't need to play the video first.

## Set up once

1. Set up [word mining](word-mining.md#configure-the-fields-once). Episode mining uses the same note type, field mapping and tags. **Front field** has to be mapped, because that's how it knows which words you have.
2. Install the [Yomitan API](https://github.com/yomidevs/yomitan-api#installation). It needs Python. Then turn on **Enable Yomitan API** in Yomitan's advanced settings under **General**, and press **Test** there.
3. Keep Anki and the browser with Yomitan open while mining.

If Yomitan has an Anki card format for your word note type, cards get the same field contents that Yomitan's **+** button would give them. Otherwise the page guesses from the field names, as in the [Yomitan setup guide](word-mining.md#configure-the-fields-once).

## Find and add words

1. Open the video in mpv and check the loaded subtitle tracks on the page. Hide signs or songs with the [style filter](subtitle-configuration.md#filter-and-clean-the-text). Hidden styles aren't searched.
2. Click **Mine episode** and choose where cards go: a new deck named after the video, or an existing deck. Episodes of one show share a deck when the filename pattern removes the episode number.
3. Click **Find new words**. Untick anything you don't want. You can filter the list and sort it by how often a word is used in the episode or in the language. The second needs a frequency dictionary in Yomitan.
4. Click **Add**. Each card gets the first line that uses the word, its translation, audio and a screenshot. Turn off **Dialogue audio and screenshots** to go faster.

You can hide the page while it works. Other sends to Anki wait until it finishes. If you cancel or something fails, cards already added stay in Anki and the rest stay in the list.

| Option | What it does |
| --- | --- |
| **not in any deck** | Skips a word if any note of your word note type has it. |
| **not in the chosen deck** | Checks only the destination deck and its subdecks. Words from your other decks can be added again. |
| **Review the list before adding** | When off, **Find and add all** adds everything it finds. The top bar also gets a one-click **Add all new words** button. |
| **Expressions, idioms and grammar** | Includes entries your dictionaries mark as expressions, idioms or proverbs, and entries from grammar dictionaries. Words inside an expression are listed separately either way. |

Particles and other basic function words are always left out. Readings in brackets after kanji, such as 五条(ごじょう), are skipped too. Other names and wrongly split words can still appear, so review the list the first few times or turn on [Check the words](#ai-help).

New cards count as your newest cards for [the automatic target](word-mining.md#select-the-right-card). Pick the card yourself if you add a line to a word card straight afterwards.

## AI help

Both options are off at first, and use the same service.

**Check the words** has an AI model read each new word in its line:

- Names, and words that were split or matched wrongly, are unticked and show the reason. They're all under **Flagged by AI**. Tick any that it got wrong.
- A wrong reading is corrected if your dictionaries have the right one for that word, and the meaning changes to match. Otherwise the word may be flagged instead.
- Only a word's first line is checked.
- If the check fails, **Find and add all** adds nothing, so you can review the list yourself.

**Pick lines to study** is for what a dictionary can't tell, such as when a line matters because of its context. The model chooses lines with expressions, figures of speech, grammar or implied meaning and explains each one. It only picks from sentences that are good to mine: complete, clear without having seen the scene, and showing how the phrase is used. A useful phrase in a poor sentence is left out, so some episodes give only a few lines. They become sentence cards, so set up [sentence mining](sentence-mining.md) as well. The explanation goes in the field you choose, such as `Notes` in *Subminer Sentence*.

| Service | What you need | Model used |
| --- | --- | --- |
| **Your own chat** | Any AI chat app, free or with a subscription | The one you pick there |
| **Claude** | An [Anthropic API key](https://platform.claude.com/settings/keys) | Claude Opus 5.6 |
| **ChatGPT** | An [OpenAI API key](https://platform.openai.com/api-keys) | GPT-6.2 Sol |
| **Grok** | An [xAI API key](https://console.x.ai) | Grok 4.7 |
| **Local model** | [llama.cpp](https://github.com/ggml-org/llama.cpp) running on your computer | The one you load |

- Claude, ChatGPT and Grok charge your API account for each search. A subscription to their chat apps doesn't cover it, but you can [use the chat app itself](#use-your-own-chat). A long film costs more than a short episode.
- The text of the primary subtitles is sent to the service you choose, along with the new words and their dictionary meanings when you check them. The video, translations and your Anki cards aren't. With a local model on your computer, nothing leaves it.
- Each service has its own key, stored unencrypted in this browser. Clear the box to remove it.
- Explanations are in the language of the secondary subtitle track, or English without one. They can be wrong, so check anything surprising.

### Use your own chat

This needs no API key. You carry the question and the answer between the page and the chat app yourself.

1. Tick **Check the words**, **Pick lines to study** or both, and choose **Your own chat** under **Service**.
2. Click **Find new words**. If you already have a list from another service, you can keep using it.
3. Click **Copy prompt** and paste it into a new chat. It has the instructions, the words and the lines. If it's too long to paste, click **Download as a file**, attach the file and ask the chat to follow it.
4. Copy the chat's whole reply, paste it into the box on the page and click **Apply reply**.
5. Review the list and add the cards as usual.

The chat app gets the same text a paid service would. **Find and add all** stops before adding, so you can ask the chat first. Keep the page open until you've pasted the reply. If you do reload it, search again with the same options before pasting.

### Use a local model

1. Start llama.cpp's server with a chat model that knows both languages: `llama-server -m model.gguf -c 16384`.
2. Choose **Local model** under **Service**. Set **Server address** to the one `llama-server` prints when it starts. It's usually `http://127.0.0.1:9931`, or port 8080 in older versions.
3. Leave **Model** empty unless your server offers several. Enter an API key only if you started the server with `--api-key`.

Small models pick weaker lines, flag good words and miss bad ones more often, so use the largest one that runs well on your computer. Lines are picked with thinking turned off where the model allows it. The model then thinks about its picks again and drops the weak ones. Expect about a minute for every 80 lines with an 8B model on an RTX 4080.

Checking words needs thinking, so it's slow: about 2 seconds a word with an 8B model on an RTX 4080, or 10 minutes for 300 new words. A check that rejects most of the words it was given is ignored.

## If it doesn't work

| Message | Next step |
| --- | --- |
| Can't reach the Yomitan API | Open the browser that has Yomitan. Press **Test** in Yomitan's API settings. |
| No AI picks: Couldn't reach llama.cpp | Start `llama-server` and check **Server address**. If you started it with `--cors-origins`, add this page's address. |
| That reply isn't in the expected format | Copy the whole code block. If the chat stopped early, ask it to send the complete JSON again. |
| The AI couldn't check some words | Review those words yourself, or try a larger model. |
| The AI gave no usable reply for some lines | Usually a local model that ran out of room or repeated itself. Start `llama-server` with a larger `-c`, or try another model. |
| Yomitan didn't recognise any words | Update Yomitan, and check that its active profile has a dictionary for the subtitle language. |
| This subtitle track is made of pictures | Blu-ray and DVD subtitles are often images. Load a text subtitle file instead. |
| ffmpeg couldn't read this subtitle track | Streams and some unusual files can't be read this way. Try a local file, or convert the subtitles to UTF-8. |

[All guides](../README.md#documentation) · [Troubleshooting](troubleshooting.md) · [FAQ](faq.md)
